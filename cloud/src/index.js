// Askesis on Cloudflare: serves the tracker page and API for everyone with an
// account, and runs the nudge rules for each of them every minute.
//
// Who's who: Cloudflare Access signs people in and the Worker reads their email
// from Access's token. Only invited emails get an account. The Windows tray app
// skips Access (see /api/device/ below) and signs in with its own device key.
//
// Notifications go out two ways: web push straight to browsers and phones, and
// an outbox the tray apps collect from every 20 seconds.
import * as core from "./core.js";
import { accessEmail } from "./access.js";
import { b64urlEncode, notificationFor, sendPush } from "./push.js";

// Tray notifications older than this are dropped rather than shown late.
const OUTBOX_MAX_AGE_MINUTES = 10;
const MAX_DEVICES = 10;
const MAX_PUSH_SUBSCRIPTIONS = 10;

const nowIso = () => new Date().toISOString();

// ---------- People ----------

async function signedInEmail(request, env) {
  // DEV_SKIP_ACCESS only ever comes from .dev.vars, for `wrangler dev` on this PC.
  if (env.DEV_SKIP_ACCESS === "1") return (request.headers.get("X-Dev-Email") || "admin@example.com").toLowerCase();
  return accessEmail(request, env).catch(() => null);
}

const admins = (env) => (env.ADMIN_EMAILS || "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
const isAdmin = (env, email) => admins(env).includes(email);

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Finds the person's account, finishing it on their first sign-in. Returns null if they aren't invited.
async function account(env, email, request) {
  let user = await env.DB.prepare("SELECT email, joined, last_seen FROM users WHERE email = ?").bind(email).first();
  if (!user && isAdmin(env, email)) {
    await env.DB.prepare("INSERT OR IGNORE INTO users (email, created) VALUES (?, ?)").bind(email, nowIso()).run();
    user = { email, joined: null, last_seen: null };
  }
  if (!user) return null;
  if (!user.joined) {
    // First sign-in: start their tracker in the time zone Cloudflare places them in.
    const data = core.newData(request.cf?.timezone);
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET joined = ? WHERE email = ?").bind(nowIso(), email),
      env.DB.prepare("INSERT OR IGNORE INTO user_state (email, data, version) VALUES (?, ?, 1)").bind(email, JSON.stringify(data)),
    ]);
  } else if (!user.last_seen || Date.now() - Date.parse(user.last_seen) > 10 * 60000) {
    await env.DB.prepare("UPDATE users SET last_seen = ? WHERE email = ?").bind(nowIso(), email).run();
  }
  return { email, admin: isAdmin(env, email) };
}

// ---------- Tracker data ----------

async function load(env, email) {
  let row = await env.DB.prepare("SELECT data, version FROM user_state WHERE email = ?").bind(email).first();
  if (!row) {
    // A joined account should always have data; if it's missing, start fresh rather than fail every request.
    await env.DB.prepare("INSERT OR IGNORE INTO user_state (email, data, version) VALUES (?, ?, 1)")
      .bind(email, JSON.stringify(core.newData())).run();
    row = await env.DB.prepare("SELECT data, version FROM user_state WHERE email = ?").bind(email).first();
  }
  const data = JSON.parse(row.data);
  // Settings added in later versions get their defaults.
  data.settings = { ...core.DEFAULT_SETTINGS, ...data.settings };
  return { data, version: row.version };
}

// Saves only if nobody else saved since we loaded, so a timer finishing and a
// click on the page can't overwrite each other.
async function save(env, email, data, version) {
  const result = await env.DB.prepare("UPDATE user_state SET data = ?, version = version + 1 WHERE email = ? AND version = ?")
    .bind(JSON.stringify(data), email, version).run();
  return result.meta.changes === 1;
}

// Runs the nudge rules, applies `change` if given, saves, and sends any notifications.
// `later` lets a request finish before the web pushes do.
async function update(env, email, change, later = (promise) => promise) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { data, version } = await load(env, email);
    const now = core.localNow(data.settings.timezone);
    const timerBefore = JSON.stringify(data.timer);
    const events = core.tick(data, now);
    // tick can also clear a paused timer at midnight without any event, which still needs saving.
    if (!change && !events.length && JSON.stringify(data.timer) === timerBefore) return { data, now };
    change?.(data, now);
    if (await save(env, email, data, version)) {
      if (events.length) await later(deliver(env, email, events, data.settings));
      return { data, now };
    }
  }
  throw new Error("state was busy, try again");
}

// ---------- Notifications ----------

async function deliver(env, email, events, settings) {
  await env.DB.batch(events.map((event) =>
    env.DB.prepare("INSERT INTO outbox (created, email, event) VALUES (?, ?, ?)").bind(nowIso(), email, JSON.stringify(event))));
  if (!env.VAPID_PRIVATE_KEY) return;
  const { results } = await env.DB.prepare("SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE email = ?").bind(email).all();
  for (const event of events) {
    const message = notificationFor(event, settings, env.APP_ORIGIN);
    await Promise.all(results.map(async (sub) => {
      const outcome = await sendPush(env, sub, message).catch(() => "failed");
      if (outcome === "gone") await env.DB.prepare("DELETE FROM push_subscriptions WHERE id = ?").bind(sub.id).run();
    }));
  }
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// The tray app's own API. Access skips this path, so the device key is the only way in.
async function handleDevice(request, env, url) {
  const match = /^Bearer\s+(\S+)$/.exec(request.headers.get("Authorization") ?? "");
  const device = match && await env.DB.prepare("SELECT id, email, outbox_cursor FROM devices WHERE token_hash = ?")
    .bind(await sha256Hex(match[1])).first();
  if (!device) return json({ error: "unknown device key" }, 401);

  if (request.method === "GET" && url.pathname === "/api/device/notifications") {
    const { results } = await env.DB.prepare("SELECT id, created, event FROM outbox WHERE email = ? AND id > ? ORDER BY id")
      .bind(device.email, device.outbox_cursor).all();
    const cutoff = new Date(Date.now() - OUTBOX_MAX_AGE_MINUTES * 60000).toISOString();
    const cursor = results.length ? results[results.length - 1].id : device.outbox_cursor;
    await env.DB.batch([
      env.DB.prepare("UPDATE devices SET outbox_cursor = ?, last_seen = ? WHERE id = ?").bind(cursor, nowIso(), device.id),
      // Every device has had a day to collect these.
      env.DB.prepare("DELETE FROM outbox WHERE created < ?").bind(new Date(Date.now() - 86400000).toISOString()),
    ]);
    const { data } = await load(env, device.email);
    return json({
      email: device.email,
      settings: data.settings,
      events: results.filter((r) => r.created >= cutoff).map((r) => JSON.parse(r.event)),
    });
  }
  return json({ error: "not found" }, 404);
}

// ---------- Page API ----------

const json = (payload, status = 200) =>
  new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

const validMinutes = (value) => (Number.isInteger(value) && value > 0 && value <= 180 ? value : undefined);

function view(data, now, me) {
  return {
    now: core.iso(now),
    me,
    habits: data.habits,
    settings: data.settings,
    days: data.days,
    timer: data.timer,
    next: core.nextInBlock(data, now),
  };
}

async function accountView(env, me) {
  const [devices, push] = await Promise.all([
    env.DB.prepare("SELECT id, name, created, last_seen FROM devices WHERE email = ? ORDER BY id").bind(me.email).all(),
    env.DB.prepare("SELECT id, label, created, endpoint FROM push_subscriptions WHERE email = ? ORDER BY id").bind(me.email).all(),
  ]);
  return {
    ...me,
    devices: devices.results,
    // The endpoint lets a browser recognise its own subscription; it isn't secret on its own.
    push: push.results,
    vapid_public_key: env.VAPID_PUBLIC_KEY ?? null,
  };
}

async function handleAdmin(env, me, path, body) {
  if (!me.admin) return json({ error: "only the admin can do that" }, 403);
  if (path === "/api/admin/users") {
    const { results } = await env.DB.prepare("SELECT email, invited_by, created, joined, last_seen FROM users ORDER BY created").all();
    return json({ users: results.map((u) => ({ ...u, admin: isAdmin(env, u.email) })) });
  }
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!EMAIL.test(email) || email.length > 254) return json({ error: "That doesn't look like an email address." }, 400);
  if (path === "/api/admin/invite") {
    await env.DB.prepare("INSERT OR IGNORE INTO users (email, invited_by, created) VALUES (?, ?, ?)").bind(email, me.email, nowIso()).run();
    return handleAdmin(env, me, "/api/admin/users", {});
  }
  if (path === "/api/admin/remove") {
    if (isAdmin(env, email)) return json({ error: "The admin account can't be removed." }, 400);
    // Delete children first so this works whether or not foreign keys cascade.
    await env.DB.batch(["outbox", "push_subscriptions", "devices", "user_state", "users"].map((table) =>
      env.DB.prepare(`DELETE FROM ${table} WHERE email = ?`).bind(email)));
    return handleAdmin(env, me, "/api/admin/users", {});
  }
  return json({ error: "not found" }, 404);
}

async function handleApi(request, env, url, me, ctx) {
  const later = (promise) => ctx.waitUntil(promise);

  if (request.method === "GET" && url.pathname === "/api/state") {
    const { data, now } = await update(env, me.email, undefined, later);
    return json(view(data, now, me));
  }
  if (request.method === "GET" && url.pathname === "/api/account") return json(await accountView(env, me));
  if (request.method === "GET" && url.pathname === "/api/admin/users") return handleAdmin(env, me, url.pathname, {});

  if (request.method !== "POST") return json({ error: "not found" }, 404);
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "bad json" }, 400);
  }

  if (url.pathname.startsWith("/api/admin/")) return handleAdmin(env, me, url.pathname, body);

  // Windows tray apps. The key is shown once; only its hash is stored.
  if (url.pathname === "/api/devices/add") {
    const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 60) : "Windows PC";
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM devices WHERE email = ?").bind(me.email).first("n");
    if (count >= MAX_DEVICES) return json({ error: `You can connect up to ${MAX_DEVICES} computers.` }, 400);
    const key = `ask_${b64urlEncode(crypto.getRandomValues(new Uint8Array(32)))}`;
    const latest = (await env.DB.prepare("SELECT MAX(id) AS id FROM outbox").first("id")) ?? 0;
    await env.DB.prepare("INSERT INTO devices (email, name, token_hash, outbox_cursor, created) VALUES (?, ?, ?, ?, ?)")
      .bind(me.email, name, await sha256Hex(key), latest, nowIso()).run();
    return json({ key, account: await accountView(env, me) });
  }
  if (url.pathname === "/api/devices/remove") {
    await env.DB.prepare("DELETE FROM devices WHERE id = ? AND email = ?").bind(Number(body.id), me.email).run();
    return json({ account: await accountView(env, me) });
  }

  // Web push.
  if (url.pathname === "/api/push/subscribe") {
    const { endpoint, keys } = body;
    const valid = typeof endpoint === "string" && endpoint.startsWith("https://") && endpoint.length < 2000
      && typeof keys?.p256dh === "string" && typeof keys?.auth === "string";
    if (!valid) return json({ error: "That isn't a push subscription." }, 400);
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM push_subscriptions WHERE email = ? AND endpoint != ?")
      .bind(me.email, endpoint).first("n");
    if (count >= MAX_PUSH_SUBSCRIPTIONS) return json({ error: `You can turn on notifications on up to ${MAX_PUSH_SUBSCRIPTIONS} devices.` }, 400);
    const label = typeof body.label === "string" ? body.label.slice(0, 60) : null;
    // One row per browser; signing in as someone else on the same browser moves it to them.
    await env.DB.prepare(`INSERT INTO push_subscriptions (email, endpoint, p256dh, auth, label, created) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(endpoint) DO UPDATE SET email = excluded.email, p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label`)
      .bind(me.email, endpoint, keys.p256dh, keys.auth, label, nowIso()).run();
    return json({ account: await accountView(env, me) });
  }
  if (url.pathname === "/api/push/remove") {
    await env.DB.prepare("DELETE FROM push_subscriptions WHERE email = ? AND (id = ? OR endpoint = ?)")
      .bind(me.email, Number(body.id) || -1, typeof body.endpoint === "string" ? body.endpoint : "").run();
    return json({ account: await accountView(env, me) });
  }
  if (url.pathname === "/api/notify/test") {
    const { data } = await load(env, me.email);
    await deliver(env, me.email, [{ kind: "test" }], data.settings);
    return json({ ok: true });
  }

  const routes = {
    "/api/toggle": (data, now) => {
      const key = /^\d{4}-\d{2}-\d{2}$/.test(body.date ?? "") ? body.date : core.dayKey(now);
      core.toggle(data, key, body.habit);
    },
    "/api/timer/start": (data, now) => core.startTimer(data, body.habit, now, validMinutes(body.minutes)),
    "/api/timer/stop": (data) => core.stopTimer(data),
    "/api/timer/pause": (data, now) => core.pauseTimer(data, now),
    "/api/timer/resume": (data, now) => core.resumeTimer(data, now),
    "/api/skip": (data, now) => core.skip(data, body.habit, now),
    "/api/settings": (data) => { data.settings = core.cleanSettings(data.settings, body, data.habits); },
    "/api/habits/add": (data) => core.addHabit(data, body.name),
    "/api/habits/rename": (data) => core.renameHabit(data, body.habit, body.name),
    "/api/habits/remove": (data) => core.removeHabit(data, body.habit),
    "/api/habits/move": (data) => core.moveHabit(data, body.habit, body.step === -1 ? -1 : 1),
  };
  const needsHabit = ["/api/toggle", "/api/timer/start", "/api/skip"];
  const change = routes[url.pathname];
  if (!change) return json({ error: "not found" }, 404);
  try {
    const { data, now } = await update(env, me.email, (data, now) => {
      if (needsHabit.includes(url.pathname) && !data.habits.includes(body.habit)) throw new core.HabitError("Unknown habit.");
      change(data, now);
    }, later);
    return json(view(data, now, me));
  } catch (error) {
    if (error instanceof core.HabitError) return json({ error: error.message }, 400);
    throw error;
  }
}

function notInvitedPage(email) {
  const safe = email.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Askesis</title><link rel="stylesheet" href="/style.css"></head><body><main class="page"><header class="masthead"><h1>Askesis</h1></header>
<section class="now"><p class="habit">You need an invite</p><p class="sub">You're signed in as ${safe}, but that email doesn't have an Askesis account yet.
Ask whoever runs Askesis to invite this address, then come back.</p>
<div class="actions"><a class="button" href="/cdn-cgi/access/logout">Sign out</a></div></section></main></body></html>`,
  { status: 403, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // The install manifest and icons don't need a sign-in; phones fetch them without cookies.
    if (url.pathname.startsWith("/public/")) return env.ASSETS.fetch(request);
    if (url.pathname.startsWith("/api/device/")) return handleDevice(request, env, url);

    if (env.DEV_SKIP_ACCESS !== "1" && (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD)) {
      return new Response("Askesis is waiting for Cloudflare Access to be set up.", { status: 503 });
    }
    const email = await signedInEmail(request, env);
    if (!email) return new Response("Not signed in.", { status: 403 });
    const me = await account(env, email, request);
    if (!me) {
      if (url.pathname.startsWith("/api/")) return json({ error: "not invited" }, 403);
      // The not-invited page needs the stylesheet.
      if (url.pathname === "/style.css") return env.ASSETS.fetch(request);
      return notInvitedPage(email);
    }

    // Links from notification buttons.
    if (request.method === "GET" && (url.pathname === "/start" || url.pathname === "/skip")) {
      const habit = url.searchParams.get("habit");
      await update(env, me.email, (data, now) => {
        if (!data.habits.includes(habit)) return;
        if (url.pathname === "/start") core.startTimer(data, habit, now);
        else core.skip(data, habit, now);
      }, (promise) => ctx.waitUntil(promise));
      return Response.redirect(new URL("/", url).toString(), 303);
    }
    if (url.pathname.startsWith("/api/")) return handleApi(request, env, url, me, ctx);
    return env.ASSETS.fetch(request);
  },

  async scheduled(_controller, env, ctx) {
    const { results } = await env.DB.prepare("SELECT email FROM users WHERE joined IS NOT NULL").all();
    // One person's bad data shouldn't stop everyone else's nudges.
    await Promise.all(results.map(({ email }) => update(env, email).catch((error) => console.error(email, error))));
  },
};

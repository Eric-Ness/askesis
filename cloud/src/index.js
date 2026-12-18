// Askesis on Cloudflare: serves the tracker page and API for everyone with an
// account, and runs the nudge rules for each of them every minute.
//
// Who's who: people sign in with a username and password (auth.js). Anyone can
// sign up from the home page; the admin can also add people and hand them one-time
// setup links. The Windows tray app signs in with its own device key (see
// /api/device/ below).
//
// Accounts are keyed by `users.email`: an email for accounts from before
// usernames, the username for everyone added since.
//
// Notifications go out two ways: web push straight to browsers and phones, and
// an outbox the tray apps collect from every 20 seconds.
import * as core from "./core.js";
import {
  CLEAR, Problem, USERNAME, changePassword, confirmPassword, newRecoveryCode, recover, setUp, setupLink, signIn, signOut, signUp, whoIs,
} from "./auth.js";
import { b64urlEncode, notificationFor, sendPush } from "./push.js";
import { deviceKind, oldAddress } from "./move.js";

// Tray notifications older than this are dropped rather than shown late.
const OUTBOX_MAX_AGE_MINUTES = 10;
const MAX_DEVICES = 10;
const MAX_PUSH_SUBSCRIPTIONS = 10;

const nowIso = () => new Date().toISOString();

// ---------- People ----------

const admins = (env) => (env.ADMIN_EMAILS || "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
const isAdmin = (env, email) => admins(env).includes(email);

// The signed-in person, or null.
async function signedIn(request, env) {
  const user = await whoIs(request, env);
  if (!user) return null;
  if (!user.last_seen || Date.now() - Date.parse(user.last_seen) > 10 * 60000) {
    await env.DB.prepare("UPDATE users SET last_seen = ? WHERE email = ?").bind(nowIso(), user.email).run();
  }
  return { email: user.email, username: user.username, admin: isAdmin(env, user.email) };
}

// First password: start their tracker in the time zone Cloudflare places them in.
const welcome = (env, request) => (email) => env.DB.batch([
  env.DB.prepare("UPDATE users SET joined = ? WHERE email = ? AND joined IS NULL").bind(nowIso(), email),
  env.DB.prepare("INSERT OR IGNORE INTO user_state (email, data, version) VALUES (?, ?, 1)").bind(email, JSON.stringify(core.newData(request.cf?.timezone))),
]);

// ---------- Tracker data ----------

function parse(row) {
  const data = JSON.parse(row.data);
  // Settings added in later versions get their defaults.
  data.settings = { ...core.DEFAULT_SETTINGS, ...data.settings };
  return { data, version: row.version };
}

async function load(env, email) {
  let row = await env.DB.prepare("SELECT data, version FROM user_state WHERE email = ?").bind(email).first();
  if (!row) {
    // A joined account should always have data; if it's missing, start fresh rather than fail every request.
    await env.DB.prepare("INSERT OR IGNORE INTO user_state (email, data, version) VALUES (?, ?, 1)")
      .bind(email, JSON.stringify(core.newData())).run();
    row = await env.DB.prepare("SELECT data, version FROM user_state WHERE email = ?").bind(email).first();
  }
  return parse(row);
}

// Saves only if nobody else saved since we loaded, so a timer finishing and a
// click on the page can't overwrite each other.
async function save(env, email, data, version) {
  const result = await env.DB.prepare("UPDATE user_state SET data = ?, version = version + 1 WHERE email = ? AND version = ?")
    .bind(JSON.stringify(data), email, version).run();
  return result.meta.changes === 1;
}

// Runs the nudge rules, applies `change` if given, saves, and sends any notifications.
// `later` lets a request finish before the web pushes do. `loaded` is state already read, to skip one query.
async function update(env, email, change, later = (promise) => promise, loaded = null) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { data, version } = attempt === 0 && loaded ? loaded : await load(env, email);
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

// The tray app's own API. It has no sign-in cookie, so the device key is the only way in.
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

const json = (payload, status = 200, cookie) => new Response(JSON.stringify(payload), {
  status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...(cookie ? { "Set-Cookie": cookie } : {}) },
});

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
    env.DB.prepare("SELECT id, label, created, endpoint, origin FROM push_subscriptions WHERE email = ? ORDER BY id").bind(me.email).all(),
  ]);
  return {
    ...me,
    devices: devices.results,
    // The endpoint lets a browser recognise its own subscription; it isn't secret on its own.
    push: push.results,
    vapid_public_key: env.VAPID_PUBLIC_KEY ?? null,
  };
}

async function handleAdmin(env, me, path, body, origin) {
  if (!me.admin) return json({ error: "only the admin can do that" }, 403);
  const people = async (extra = {}) => {
    const { results } = await env.DB.prepare("SELECT email, username, created, joined, last_seen, hash IS NOT NULL AS ready FROM users ORDER BY created").all();
    return json({ ...extra, users: results.map((u) => ({ key: u.email, username: u.username, created: u.created, joined: u.joined, last_seen: u.last_seen, ready: Boolean(u.ready), admin: isAdmin(env, u.email) })) });
  };
  if (path === "/api/admin/users") return people();
  if (path === "/api/admin/add") {
    const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
    if (!USERNAME.test(username)) return json({ error: "Use 2 to 30 letters, numbers, dots or dashes for the username." }, 400);
    const taken = await env.DB.prepare("SELECT 1 FROM users WHERE username = ?1 OR email = ?1").bind(username).first();
    if (taken) return json({ error: "That username is taken." }, 400);
    await env.DB.prepare("INSERT INTO users (email, username, invited_by, created) VALUES (?, ?, ?, ?)").bind(username, username, me.email, nowIso()).run();
    return people({ link: await setupLink(env, username, origin), for: username });
  }
  const key = typeof body.key === "string" ? body.key : "";
  const user = await env.DB.prepare("SELECT email, username FROM users WHERE email = ?").bind(key).first();
  if (!user?.username) return json({ error: "No such person." }, 400);
  // A new link is also how a forgotten password is replaced.
  if (path === "/api/admin/link") return people({ link: await setupLink(env, user.email, origin), for: user.username });
  if (path === "/api/admin/remove") {
    if (isAdmin(env, user.email)) return json({ error: "The admin account can't be removed." }, 400);
    await deleteAccount(env, user.email);
    return people();
  }
  return json({ error: "not found" }, 404);
}

// Everything a person's account holds, child tables first so this works whether or not foreign keys cascade.
const deleteAccount = (env, email) => env.DB.batch(["sessions", "setup_codes", "outbox", "push_subscriptions", "devices", "user_state", "users"].map((table) =>
  env.DB.prepare(`DELETE FROM ${table} WHERE email = ?`).bind(email)));

async function handleAccount(request, env, url, me, body) {
  try {
    if (url.pathname === "/api/account/password") return json({ ok: true }, 200, await changePassword(env, me.email, body));
    if (url.pathname === "/api/account/recovery") return json({ recovery: await newRecoveryCode(env, me.email, body) });
    if (url.pathname === "/api/account/delete") {
      if (me.admin) return json({ error: "The admin account can't be deleted here." }, 400);
      await confirmPassword(env, me.email, body.password);
      await deleteAccount(env, me.email);
      return json({ ok: true }, 200, CLEAR);
    }
  } catch (error) {
    if (error instanceof Problem) return json({ error: error.message }, 400);
    throw error;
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
  if (request.method === "GET" && url.pathname === "/api/admin/users") return handleAdmin(env, me, url.pathname, {}, url.origin);

  if (request.method !== "POST") return json({ error: "not found" }, 404);
  let body;
  try {
    body = (await request.json()) ?? {};
  } catch {
    return json({ error: "bad json" }, 400);
  }
  if (typeof body !== "object") return json({ error: "bad json" }, 400);

  if (url.pathname === "/api/logout") {
    await signOut(request, env);
    return json({ ok: true }, 200, CLEAR);
  }
  if (url.pathname.startsWith("/api/admin/")) return handleAdmin(env, me, url.pathname, body, url.origin);
  if (url.pathname.startsWith("/api/account/")) return handleAccount(request, env, url, me, body);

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
    await env.DB.prepare(`INSERT INTO push_subscriptions (email, endpoint, p256dh, auth, label, created, origin) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(endpoint) DO UPDATE SET email = excluded.email, p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label, origin = excluded.origin`)
      .bind(me.email, endpoint, keys.p256dh, keys.auth, label, nowIso(), url.origin).run();
    // The same kind of device still subscribed at the old address would get every nudge twice.
    const { results: old } = await env.DB.prepare("SELECT id, label FROM push_subscriptions WHERE email = ? AND origin IS NULL").bind(me.email).all();
    const retire = old.filter((sub) => deviceKind(sub.label) && deviceKind(sub.label) === deviceKind(label));
    if (retire.length) await env.DB.batch(retire.map((sub) => env.DB.prepare("DELETE FROM push_subscriptions WHERE id = ?").bind(sub.id)));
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

// What can be fetched without signing in: the home page, the login and sign-up page and what they need.
// Files under /public/ are open too: screenshots, the Windows app download, and the files phones fetch
// without cookies when installing the app. None of it holds anyone's data.
const OPEN = ["/login", "/login.js", "/style.css", "/home.css", "/favicon.png", "/privacy"];
// Pages served from another file: the sign-up and forgotten-password forms are modes of the login page.
const SAME_AS = { "/signup": "/login", "/forgot": "/login" };

async function handleLogin(request, env, url) {
  try {
    const body = await request.json();
    if (url.pathname === "/api/login") return json({ ok: true }, 200, await signIn(request, env, body));
    if (url.pathname === "/api/signup" || url.pathname === "/api/recover") {
      const { username, recovery, cookie } = url.pathname === "/api/signup"
        ? await signUp(request, env, body, welcome(env, request)) : await recover(request, env, body);
      return json({ username, recovery }, 200, cookie);
    }
    const { username, cookie } = await setUp(request, env, body, welcome(env, request));
    return json({ username }, 200, cookie);
  } catch (error) {
    if (error instanceof Problem) return json({ error: error.message }, 400);
    if (error instanceof SyntaxError) return json({ error: "bad json" }, 400);
    throw error;
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // The old address, and www., keep only what installed copies need; everything else moves.
    const appHost = new URL(env.APP_ORIGIN).hostname;
    const old = (env.OLD_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean);
    if (old.includes(url.hostname) || url.hostname === `www.${appHost}`) {
      const route = oldAddress(url, env.APP_ORIGIN);
      if (route === "device") return handleDevice(request, env, url);
      if (route === "asset") return env.ASSETS.fetch(request);
      if (route === "signed-out") return json({ error: "Askesis has moved to askesisapp.org. Please sign in there." }, 401);
      return new Response(null, { status: 301, headers: { Location: route, "Cache-Control": "no-store" } });
    }

    if (url.pathname.startsWith("/api/device/")) return handleDevice(request, env, url);
    if (!env.PEPPER) return new Response("Askesis isn't set up yet.", { status: 503 });
    // HEAD too, so download managers and link checkers can ask about a file before fetching it.
    const reading = request.method === "GET" || request.method === "HEAD";
    if (reading && (url.pathname.startsWith("/public/") || OPEN.includes(url.pathname))) return env.ASSETS.fetch(request);
    if (request.method === "GET" && SAME_AS[url.pathname]) return env.ASSETS.fetch(new Request(new URL(SAME_AS[url.pathname], url), request));
    // What the sign-up form needs to know. The Turnstile site key is public by design.
    if (request.method === "GET" && url.pathname === "/api/config") {
      return json({ turnstile: env.TURNSTILE_SITE_KEY ?? null, signup: Boolean(env.TURNSTILE_SECRET && env.TURNSTILE_SITE_KEY) });
    }
    if (request.method === "POST") {
      // Only Askesis's own pages may make changes.
      if (request.headers.get("Origin") !== url.origin || !request.headers.get("Content-Type")?.startsWith("application/json")) {
        return json({ error: "not allowed" }, 403);
      }
      if (Number(request.headers.get("Content-Length") ?? 0) > 20000) return json({ error: "too big" }, 413);
      if (["/api/login", "/api/setup", "/api/signup", "/api/recover"].includes(url.pathname)) return handleLogin(request, env, url);
    }
    const me = await signedIn(request, env);
    if (!me) {
      if (url.pathname.startsWith("/api/")) return json({ error: "Please sign in." }, 401);
      // Visitors who aren't signed in get the home page.
      if (request.method === "GET" && url.pathname === "/") {
        const page = await env.ASSETS.fetch(new Request(new URL("/home", url), request));
        return new Response(page.body, { status: page.status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
      }
      return new Response(null, { status: 302, headers: { Location: "/login", "Cache-Control": "no-store" } });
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
    const now = Date.now();
    // Everyone's state in one query, so the cost per minute barely grows with the number of people.
    // Only those whose nudges or timers changed are written back.
    const [{ results }] = await env.DB.batch([
      env.DB.prepare("SELECT s.email, s.data, s.version FROM user_state s JOIN users u ON u.email = s.email WHERE u.joined IS NOT NULL"),
      env.DB.prepare("DELETE FROM sessions WHERE expires < ?").bind(now),
      env.DB.prepare("DELETE FROM setup_codes WHERE expires < ?").bind(now),
      env.DB.prepare("DELETE FROM attempts WHERE resets < ?").bind(now),
    ]);
    // One person's bad data shouldn't stop everyone else's nudges.
    await Promise.all(results.map((row) => update(env, row.email, undefined, undefined, parse(row)).catch((error) => console.error(row.email, error))));
  },
};

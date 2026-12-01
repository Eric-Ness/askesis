// Askesis on Cloudflare: serves the tracker page and API, and runs the nudge
// rules every minute. Notifications wait in the outbox until the Windows tray
// app collects them.
import * as core from "./core.js";
import { verifyAccess } from "./access.js";

// Notifications older than this are dropped rather than shown late.
const OUTBOX_MAX_AGE_MINUTES = 10;

async function load(env) {
  const row = await env.DB.prepare("SELECT data, version FROM state WHERE id = 1").first();
  if (!row) return { data: core.newData(), version: 0 };
  const data = JSON.parse(row.data);
  // Settings added in later versions get their defaults.
  data.settings = { ...core.DEFAULT_SETTINGS, ...data.settings };
  return { data, version: row.version };
}

// Saves only if nobody else saved since we loaded, so a timer finishing and a
// click on the page can't overwrite each other.
async function save(env, data, version) {
  const json = JSON.stringify(data);
  const result = version === 0
    ? await env.DB.prepare("INSERT OR IGNORE INTO state (id, data, version) VALUES (1, ?, 1)").bind(json).run()
    : await env.DB.prepare("UPDATE state SET data = ?, version = version + 1 WHERE id = 1 AND version = ?")
      .bind(json, version).run();
  return result.meta.changes === 1;
}

async function update(env, change) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { data, version } = await load(env);
    const now = core.localNow(data.settings.timezone);
    const timerBefore = JSON.stringify(data.timer);
    const events = core.tick(data, now);
    // tick can also clear a paused timer at midnight without any event, which still needs saving.
    if (!change && !events.length && JSON.stringify(data.timer) === timerBefore) return { data, now };
    change?.(data, now);
    if (await save(env, data, version)) {
      if (events.length) {
        await env.DB.batch(events.map((event) =>
          env.DB.prepare("INSERT INTO outbox (created, event) VALUES (?, ?)")
            .bind(new Date().toISOString(), JSON.stringify(event))));
      }
      return { data, now };
    }
  }
  throw new Error("state was busy, try again");
}

function view(data, now) {
  return {
    now: core.iso(now),
    habits: data.habits,
    settings: data.settings,
    days: data.days,
    timer: data.timer,
    next: core.nextInBlock(data, now),
  };
}

const json = (payload, status = 200) =>
  new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

const validMinutes = (value) => (Number.isInteger(value) && value > 0 && value <= 180 ? value : undefined);

async function handleApi(request, env, url) {
  if (request.method === "GET" && url.pathname === "/api/state") {
    const { data, now } = await update(env);
    return json(view(data, now));
  }

  // The tray app collects new notifications here.
  if (request.method === "GET" && url.pathname === "/api/notifications") {
    const cutoff = new Date(Date.now() - OUTBOX_MAX_AGE_MINUTES * 60000).toISOString();
    const { results } = await env.DB.prepare("SELECT id, created, event FROM outbox WHERE delivered = 0 ORDER BY id").all();
    if (results.length) {
      await env.DB.prepare(`UPDATE outbox SET delivered = 1 WHERE id IN (${results.map(() => "?").join(",")})`)
        .bind(...results.map((r) => r.id)).run();
    }
    await env.DB.prepare("DELETE FROM outbox WHERE delivered = 1 AND created < ?")
      .bind(new Date(Date.now() - 7 * 86400000).toISOString()).run();
    const { data } = await load(env);
    return json({
      settings: data.settings,
      events: results.filter((r) => r.created >= cutoff).map((r) => JSON.parse(r.event)),
    });
  }

  if (request.method !== "POST") return json({ error: "not found" }, 404);
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "bad json" }, 400);
  }
  const habit = core.HABITS.includes(body.habit) ? body.habit : null;

  const routes = {
    "/api/toggle": habit && ((data, now) => {
      const key = /^\d{4}-\d{2}-\d{2}$/.test(body.date ?? "") ? body.date : core.dayKey(now);
      core.toggle(data, key, habit);
    }),
    "/api/timer/start": habit && ((data, now) => core.startTimer(data, habit, now, validMinutes(body.minutes))),
    "/api/timer/stop": (data) => core.stopTimer(data),
    "/api/timer/pause": (data, now) => core.pauseTimer(data, now),
    "/api/timer/resume": (data, now) => core.resumeTimer(data, now),
    "/api/skip": habit && ((data, now) => core.skip(data, habit, now)),
    "/api/settings": (data) => { data.settings = core.cleanSettings(data.settings, body); },
  };
  const change = routes[url.pathname];
  if (!change) return json({ error: "not found" }, 404);
  const { data, now } = await update(env, change);
  return json(view(data, now));
}

export default {
  async fetch(request, env) {
    // DEV_SKIP_ACCESS only ever comes from .dev.vars, for `wrangler dev` on this PC.
    if (env.DEV_SKIP_ACCESS !== "1") {
      if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) {
        return new Response("Askesis is waiting for Cloudflare Access to be set up.", { status: 503 });
      }
      if (!(await verifyAccess(request, env).catch(() => false))) {
        return new Response("Not signed in.", { status: 403 });
      }
    }

    const url = new URL(request.url);
    // Links from notification buttons.
    if (request.method === "GET" && (url.pathname === "/start" || url.pathname === "/skip")) {
      const habit = url.searchParams.get("habit");
      if (core.HABITS.includes(habit)) {
        await update(env, (data, now) =>
          url.pathname === "/start" ? core.startTimer(data, habit, now) : core.skip(data, habit, now));
      }
      return Response.redirect(new URL("/", url).toString(), 303);
    }
    if (url.pathname.startsWith("/api/")) return handleApi(request, env, url);
    return env.ASSETS.fetch(request);
  },

  async scheduled(_controller, env) {
    await update(env);
  },
};

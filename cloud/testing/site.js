// Runs the real Worker for tests: its real queries on SQLite (which D1 is), its real migrations, and stand-ins
// for the outside world (Turnstile and push services), so nothing leaves this computer.
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { setupLink } from "../src/auth.js";
import { b64urlEncode } from "../src/push.js";
import worker from "../src/index.js";

export const ORIGIN = "https://askesisapp.org";
export const PASSWORD = "a few random words";
const MIGRATIONS = new URL("../migrations/", import.meta.url);

function database() {
  const db = new DatabaseSync(":memory:");
  for (const file of readdirSync(MIGRATIONS).sort()) db.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
  const statement = (sql, values = []) => {
    // ?1, ?2 and so on count as names in Node's SQLite.
    const args = /\?\d/.test(sql) ? [Object.fromEntries(values.map((v, i) => [`?${i + 1}`, v]))] : values;
    const now = () => {
      const query = db.prepare(sql);
      if (/^\s*SELECT|RETURNING/i.test(sql)) return { results: query.all(...args).map((row) => ({ ...row })), meta: {} };
      return { results: [], meta: { changes: Number(query.run(...args).changes) } };
    };
    return {
      now, bind: (...v) => statement(sql, v), all: async () => now(), run: async () => now(),
      first: async (column) => { const row = now().results[0]; return row ? (column ? row[column] : row) : null; },
    };
  };
  return {
    prepare: (sql) => statement(sql),
    async batch(work) {
      db.exec("BEGIN");
      try { const done = work.map((w) => w.now()); db.exec("COMMIT"); return done; } catch (error) { db.exec("ROLLBACK"); throw error; }
    },
    rows: (sql, ...values) => db.prepare(sql).all(...values).map((row) => ({ ...row })),
  };
}

const vapid = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
export const vapidPublic = vapid.publicKey;
const VAPID = {
  VAPID_PRIVATE_KEY: JSON.stringify(await crypto.subtle.exportKey("jwk", vapid.privateKey)),
  VAPID_PUBLIC_KEY: b64urlEncode(await crypto.subtle.exportKey("raw", vapid.publicKey)),
  VAPID_SUBJECT: ORIGIN,
};

// `t` is the running test. Time starts on Monday 2026-11-30 at 09:00 UTC and only moves when told to.
export function site(t, settings = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-30T09:00:00Z") });
  const env = {
    PEPPER: "pepper", ADMIN_EMAILS: " Admin@example.com ,", APP_ORIGIN: ORIGIN, OLD_HOSTS: "akesisapp.com",
    TURNSTILE_SITE_KEY: "site-key", TURNSTILE_SECRET: "secret", ...VAPID,
    DB: database(), ASSETS: { fetch: async (r) => new Response(`file ${new URL(r.url).pathname}`) }, ...settings,
  };
  const waiting = [];
  const s = {
    env, sent: [], pushStatus: 201,
    rows: env.DB.rows,
    // Moves the clock to a time that day (or an ISO time) and runs the once-a-minute job, if asked.
    at: (time) => t.mock.timers.setTime(Date.parse(time.length === 5 ? `2026-11-30T${time}:00Z` : time)),
    async minute(time) { if (time) s.at(time); await worker.scheduled({}, env, {}); },
    async settle() { while (waiting.length) await waiting.shift(); },
    // One browser, with its own cookies and address.
    browser(ip = `10.0.0.${browsers++}`) {
      let cookie = "";
      const b = {
        get cookie() { return cookie; },
        set cookie(value) { cookie = value; },
        async fetch(path, { method = "GET", headers = {}, body } = {}) {
          const url = new URL(path, ORIGIN);
          const request = new Request(url, { method, body, headers: { "CF-Connecting-IP": ip, ...(cookie ? { Cookie: `theme=x; ${cookie}` } : {}), ...(method === "POST" ? { Origin: url.origin } : {}), ...headers } });
          Object.defineProperty(request, "cf", { value: { timezone: "UTC" } });
          const res = await worker.fetch(request, env, { waitUntil: (promise) => waiting.push(promise) });
          const set = res.headers.get("Set-Cookie");
          if (set) cookie = /Max-Age=0\b/.test(set) ? "" : set.split(";")[0];
          return res;
        },
        post: (path, body = {}, headers = {}) => b.fetch(path, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json", ...headers } }),
        // The JSON answer, checked for the status expected.
        async ask(path, body, status = 200) {
          const res = await (body === undefined ? b.fetch(path) : b.post(path, body));
          const answer = await res.json();
          if (res.status !== status) throw new Error(`${path} answered ${res.status}: ${JSON.stringify(answer)}`);
          return answer;
        },
        signUp: (username, password = PASSWORD) => b.ask("/api/signup", { username, password, turnstile: "ok" }),
      };
      return b;
    },
    async person(username) { const b = s.browser(); await b.signUp(username); return b; },
    async admin() {
      await env.DB.prepare("UPDATE users SET username = 'eric' WHERE email = 'admin@example.com'").run();
      const b = s.browser();
      await b.ask("/api/setup", { code: (await setupLink(env, "admin@example.com", ORIGIN)).split("#")[1], password: PASSWORD });
      return b;
    },
  };
  let browsers = 1;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url).startsWith("https://challenges.cloudflare.com/")) {
      if (options.body.get("response") === "offline") throw new TypeError("offline");
      return Response.json({ success: options.body.get("response") === "ok" && options.body.get("secret") === "secret" });
    }
    if (s.pushStatus === "offline") throw new TypeError("offline");
    s.sent.push({ url: String(url), ...options });
    return new Response(null, { status: s.pushStatus });
  });
  return s;
}

// A browser's push subscription, and a way to read what's sent to it, as the browser would (RFC 8291).
export async function subscription(name = "one") {
  const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const mine = new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const hkdf = async (salt, secret, info, length) => new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info },
    await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]), length * 8));
  return {
    endpoint: `https://push.example/${name}`, keys: { p256dh: b64urlEncode(mine), auth: b64urlEncode(auth) },
    async read(body) {
      const salt = body.slice(0, 16), theirs = body.slice(21, 21 + body[20]), text = (s) => new TextEncoder().encode(s);
      const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: await crypto.subtle.importKey("raw", theirs, { name: "ECDH", namedCurve: "P-256" }, false, []) }, keys.privateKey, 256);
      const secret = await hkdf(auth, shared, Buffer.concat([text("WebPush: info\0"), mine, theirs]), 32);
      const key = await crypto.subtle.importKey("raw", await hkdf(salt, secret, text("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["decrypt"]);
      const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: await hkdf(salt, secret, text("Content-Encoding: nonce\0"), 12) }, key, body.slice(21 + body[20])));
      if (plain.at(-1) !== 2) throw new Error("not marked as the last record");
      return JSON.parse(new TextDecoder().decode(plain.slice(0, -1)));
    },
  };
}

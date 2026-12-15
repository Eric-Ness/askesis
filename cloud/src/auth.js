// Usernames, passwords and sessions. Passwords are mixed with the PEPPER secret before hashing, so a copy
// of the database alone isn't enough to guess them. Accounts are keyed by `users.email` (see index.js).

export class Problem extends Error {}

const DAY = 86400000;
const SESSION_DAYS = 60;
// Kept modest to fit the Worker's CPU allowance. The pepper and the attempt limits carry the rest.
const ITERATIONS = 25000;
const COOKIE = "__Host-askesis";
const WINDOW = 15 * 60000;

const enc = new TextEncoder();
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = (n) => b64(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async (text) => b64(await crypto.subtle.digest("SHA-256", enc.encode(text)));

async function hashPassword(env, password, salt, iterations) {
  const pepper = await crypto.subtle.importKey("raw", enc.encode(env.PEPPER), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mixed = await crypto.subtle.sign("HMAC", pepper, enc.encode(password.normalize("NFC")));
  const key = await crypto.subtle.importKey("raw", mixed, "PBKDF2", false, ["deriveBits"]);
  return b64(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations }, key, 256));
}

function same(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Counts an attempt and refuses once there have been too many. Counting first means parallel guesses can't slip through.
async function limit(env, key, max) {
  const now = Date.now();
  const count = await env.DB.prepare(`INSERT INTO attempts (key, count, resets) VALUES (?1, 1, ?2)
    ON CONFLICT(key) DO UPDATE SET count = CASE WHEN resets < ?3 THEN 1 ELSE count + 1 END, resets = CASE WHEN resets < ?3 THEN ?2 ELSE resets END
    RETURNING count`).bind(key, now + WINDOW, now).first("count");
  if (count > max) throw new Problem("Too many tries. Wait 15 minutes and try again.");
}

const tokenOf = (request) => (request.headers.get("Cookie") ?? "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
const cookie = (token, seconds) => `${COOKIE}=${token}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;
export const CLEAR = cookie("", 0);

// Who is signed in: { email, username, last_seen }, or null.
export async function whoIs(request, env) {
  const token = tokenOf(request);
  if (!token) return null;
  return env.DB.prepare("SELECT u.email, u.username, u.last_seen FROM sessions s JOIN users u ON u.email = s.email WHERE s.token_hash = ? AND s.expires > ?")
    .bind(await sha256(token), Date.now()).first();
}

async function startSession(env, email) {
  const token = random(32);
  await env.DB.prepare("INSERT INTO sessions (token_hash, email, expires) VALUES (?, ?, ?)")
    .bind(await sha256(token), email, Date.now() + SESSION_DAYS * DAY).run();
  return cookie(token, SESSION_DAYS * 86400);
}

export async function signIn(request, env, body) {
  const username = typeof body?.username === "string" ? body.username.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (!username || !password || username.length > 30 || password.length > 128) throw new Problem("That username or password isn't right.");
  const ip = request.headers.get("CF-Connecting-IP") ?? "local";
  await limit(env, `ip:${ip}`, 40);
  await limit(env, `pair:${username}:${ip}`, 8);
  await limit(env, `user:${username}`, 100);
  const user = await env.DB.prepare("SELECT email, salt, hash, iterations FROM users WHERE username = ?").bind(username).first();
  // Do the same work for an unknown username, so the time taken doesn't give away who has an account.
  const hash = await hashPassword(env, password, user?.salt ?? "none", user?.iterations ?? ITERATIONS);
  if (!user?.hash || !same(hash, user.hash)) throw new Problem("That username or password isn't right.");
  await env.DB.prepare("DELETE FROM attempts WHERE key = ?").bind(`pair:${username}:${ip}`).run();
  return startSession(env, user.email);
}

// Makes a one-time setup link for an account, valid 3 days, replacing any earlier one.
export async function setupLink(env, email, origin) {
  const code = random(24);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM setup_codes WHERE email = ?").bind(email),
    env.DB.prepare("INSERT INTO setup_codes (code_hash, email, expires) VALUES (?, ?, ?)").bind(await sha256(code), email, Date.now() + 3 * DAY),
  ]);
  return `${origin}/login#${code}`;
}

// Uses a setup link once to choose a password. It's also how a forgotten password is replaced, so it signs out
// every device. `onFirst(email)` runs the first time an account gets a password.
export async function setUp(request, env, body, onFirst) {
  const password = typeof body?.password === "string" ? body.password : "";
  await limit(env, `setup:${request.headers.get("CF-Connecting-IP") ?? "local"}`, 20);
  if (password.length < 10) throw new Problem("Use at least 10 characters. A few random words work well.");
  if (password.length > 128) throw new Problem("Keep the password under 128 characters.");
  const code = await env.DB.prepare("DELETE FROM setup_codes WHERE code_hash = ? AND expires > ? RETURNING email")
    .bind(await sha256(typeof body?.code === "string" ? body.code : ""), Date.now()).first();
  const user = code && await env.DB.prepare("SELECT email, username, hash FROM users WHERE email = ?").bind(code.email).first();
  if (!user?.username) throw new Problem("This setup link has been used or has expired. Ask for a new one.");
  if (!user.hash) await onFirst?.(user.email);
  const salt = random(16);
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET salt = ?, hash = ?, iterations = ? WHERE email = ?")
      .bind(salt, await hashPassword(env, password, salt, ITERATIONS), ITERATIONS, user.email),
    env.DB.prepare("DELETE FROM sessions WHERE email = ?").bind(user.email),
    env.DB.prepare("DELETE FROM setup_codes WHERE email = ?").bind(user.email),
  ]);
  return { username: user.username, cookie: await startSession(env, user.email) };
}

export async function signOut(request, env) {
  const token = tokenOf(request);
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
}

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
async function limit(env, key, max, window = WINDOW, message = "Too many tries. Wait 15 minutes and try again.") {
  const now = Date.now();
  const count = await env.DB.prepare(`INSERT INTO attempts (key, count, resets) VALUES (?1, 1, ?2)
    ON CONFLICT(key) DO UPDATE SET count = CASE WHEN resets < ?3 THEN 1 ELSE count + 1 END, resets = CASE WHEN resets < ?3 THEN ?2 ELSE resets END
    RETURNING count`).bind(key, now + window, now).first("count");
  if (count > max) throw new Problem(message);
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

// ---------- Open sign-up, recovery codes and account changes ----------

export const USERNAME = /^[a-z0-9][a-z0-9._-]{1,29}$/;
const RESERVED = new Set(["admin", "administrator", "askesis", "askesisapp", "akesisapp", "root", "support", "help", "system", "owner", "moderator"]);
const ipOf = (request) => request.headers.get("CF-Connecting-IP") ?? "local";

function newPassword(password) {
  if (typeof password !== "string" || password.length < 10) throw new Problem("Use at least 10 characters. A few random words work well.");
  if (password.length > 128) throw new Problem("Keep the password under 128 characters.");
  return password;
}

// Recovery codes are 100 random bits written as five groups of four letters and digits, without the ones
// that are easy to mix up (0/O, 1/I/L, U). Spaces, dashes and case don't matter when typing one back.
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
function recoveryCode() {
  const chars = [...crypto.getRandomValues(new Uint8Array(20))].map((b) => CROCKFORD[b & 31]).join("");
  return chars.match(/.{4}/g).join("-");
}
const tidyCode = (code) => (typeof code === "string" ? code.toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1") : "");
// Codes are random enough that one salted SHA-256 is plenty; the pepper keeps a stolen database from checking guesses.
const recoveryHash = (env, code) => sha256(`${env.PEPPER}:recovery:${tidyCode(code)}`);

// Sets a new password and recovery code, signs out every device and signs this one in.
async function resetAccount(env, email) {
  const recovery = recoveryCode();
  return { recovery, statements: async (password) => {
    const salt = random(16);
    return [
      env.DB.prepare("UPDATE users SET salt = ?, hash = ?, iterations = ?, recovery_hash = ? WHERE email = ?")
        .bind(salt, await hashPassword(env, password, salt, ITERATIONS), ITERATIONS, await recoveryHash(env, recovery), email),
      env.DB.prepare("DELETE FROM sessions WHERE email = ?").bind(email),
      env.DB.prepare("DELETE FROM setup_codes WHERE email = ?").bind(email),
    ];
  } };
}

// Cloudflare Turnstile tells people from bots. Without its secret, sign-up stays closed.
async function human(request, env, token) {
  if (!env.TURNSTILE_SECRET) throw new Problem("Sign-up isn't open yet.");
  if (typeof token !== "string" || !token || token.length > 2048) throw new Problem("Please finish the check that you're not a robot.");
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET);
  form.append("response", token);
  form.append("remoteip", ipOf(request));
  const result = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form })
    .then((r) => r.json()).catch(() => null);
  if (!result?.success) throw new Problem("The robot check didn't go through. Try it again.");
}

// Makes an account and signs it in. `onFirst(email)` starts its tracker.
export async function signUp(request, env, body, onFirst) {
  const username = typeof body?.username === "string" ? body.username.trim().toLowerCase() : "";
  if (!USERNAME.test(username)) throw new Problem("Use 2 to 30 letters, numbers, dots or dashes for the username, starting with a letter or number.");
  if (RESERVED.has(username)) throw new Problem("That username is taken.");
  const password = newPassword(body?.password);
  const ip = ipOf(request);
  await limit(env, `signup-try:${ip}`, 30);
  await human(request, env, body?.turnstile);
  const taken = await env.DB.prepare("SELECT 1 FROM users WHERE username = ?1 OR email = ?1").bind(username).first();
  if (taken) throw new Problem("That username is taken.");
  // Counted only once an account is really about to be made, so typos and taken names don't use these up.
  await limit(env, `signup:${ip}`, 5, 24 * 60 * 60000, "Too many new accounts from this network today. Try again tomorrow.");
  await limit(env, "signup:everyone", 500, 24 * 60 * 60000, "Askesis has had a lot of new accounts today. Please try again tomorrow.");
  try {
    await env.DB.prepare("INSERT INTO users (email, username, created) VALUES (?, ?, ?)").bind(username, username, new Date().toISOString()).run();
  } catch (error) {
    if (/UNIQUE/i.test(String(error?.message))) throw new Problem("That username is taken.");
    throw error;
  }
  const { recovery, statements } = await resetAccount(env, username);
  await env.DB.batch(await statements(password));
  await onFirst?.(username);
  return { username, recovery, cookie: await startSession(env, username) };
}

// A forgotten password: the username and recovery code set a new one. The code is used up and a new one given.
export async function recover(request, env, body) {
  const username = typeof body?.username === "string" ? body.username.trim().toLowerCase() : "";
  const ip = ipOf(request);
  await limit(env, `recover:${ip}`, 10);
  await limit(env, `recover-user:${username}`, 20);
  const password = newPassword(body?.password);
  const user = username && await env.DB.prepare("SELECT email, recovery_hash FROM users WHERE username = ?").bind(username).first();
  if (!user?.recovery_hash || !same(await recoveryHash(env, body?.code), user.recovery_hash)) {
    throw new Problem("That username and recovery code don't match.");
  }
  const { recovery, statements } = await resetAccount(env, user.email);
  await env.DB.batch(await statements(password));
  return { username, recovery, cookie: await startSession(env, user.email) };
}

// Checks a signed-in person's password again before a change that matters.
async function confirm(env, email, password) {
  await limit(env, `confirm:${email}`, 10);
  const user = await env.DB.prepare("SELECT salt, hash, iterations FROM users WHERE email = ?").bind(email).first();
  const hash = await hashPassword(env, typeof password === "string" ? password.slice(0, 128) : "", user?.salt ?? "none", user?.iterations ?? ITERATIONS);
  if (!user?.hash || !same(hash, user.hash)) throw new Problem("That password isn't right.");
}

// A new password signs out every other device; this one gets a fresh session.
export async function changePassword(env, email, body) {
  await confirm(env, email, body?.current);
  const password = newPassword(body?.password);
  const salt = random(16);
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET salt = ?, hash = ?, iterations = ? WHERE email = ?").bind(salt, await hashPassword(env, password, salt, ITERATIONS), ITERATIONS, email),
    env.DB.prepare("DELETE FROM sessions WHERE email = ?").bind(email),
  ]);
  return startSession(env, email);
}

// Replaces the recovery code, for someone who lost theirs or never had one.
export async function newRecoveryCode(env, email, body) {
  await confirm(env, email, body?.password);
  const recovery = recoveryCode();
  await env.DB.prepare("UPDATE users SET recovery_hash = ? WHERE email = ?").bind(await recoveryHash(env, recovery), email).run();
  return recovery;
}

export const confirmPassword = confirm;

export async function signOut(request, env) {
  const token = tokenOf(request);
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
}

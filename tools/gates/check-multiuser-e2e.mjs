// Gate G5: run the Worker locally with a fresh database and act as three
// people: Eric (admin), Bob (added by Eric) and a stranger. Checks setup links,
// sign-in, admin-only actions, per-person data, habit editing, device keys and
// per-person nudges. Needs PEPPER in cloud/.dev.vars.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cloud = fileURLToPath(new URL("../../cloud/", import.meta.url));
const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const persist = mkdtempSync(join(tmpdir(), "askesis-e2e-"));
const shell = process.platform === "win32";

const devVars = readFileSync(join(cloud, ".dev.vars"), "utf8");
assert.match(devVars, /PEPPER=./, "cloud/.dev.vars needs a PEPPER");
assert.match(devVars, /^ADMIN_EMAILS=admin@example\.com$/m, "cloud/.dev.vars needs ADMIN_EMAILS=admin@example.com");

const migrate = spawnSync("npx", ["wrangler", "d1", "migrations", "apply", "askesis", "--local", "--persist-to", persist],
  { cwd: cloud, shell, encoding: "utf8", input: "y\n" });
assert.equal(migrate.status, 0, `migrations failed:\n${migrate.stdout}\n${migrate.stderr}`);
// Eric's account exists from the 0002 migration; give it a username and a setup link.
const tool = spawnSync(process.execPath, ["../tools/setup-link.mjs", "eric", "--account", "admin@example.com", "--local", "--persist-to", persist, "--origin", BASE], { cwd: cloud, encoding: "utf8" });
assert.equal(tool.status, 0, `setup link tool failed: ${tool.stderr}`);
const ericCode = tool.stdout.trim().split("#")[1];
assert.equal(spawnSync(process.execPath, ["../tools/setup-link.mjs", "x'--"], { cwd: cloud }).status, 1, "odd usernames are refused");

const dev = spawn("npx", ["wrangler", "dev", "--port", String(PORT), "--persist-to", persist, "--test-scheduled"],
  { cwd: cloud, shell, stdio: "ignore" });
const stop = () => {
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(dev.pid), "/T", "/F"], { stdio: "ignore" });
  else dev.kill("SIGTERM");
};

// `who` is a session cookie, or null when signed out.
async function call(who, path, body, headers = {}) {
  const res = await fetch(BASE + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...(who ? { Cookie: who } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json", Origin: BASE }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text, res, cookie: res.headers.get("Set-Cookie")?.split(";")[0] };
}
const setup = async (code, password) => call(null, "/api/setup", { code, password });

const BOB = "bob";
const today = (state) => state.days[state.now.slice(0, 10)] ?? { done: [], skipped: [] };

try {
  // Wait for the dev server.
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${BASE}/public/manifest.webmanifest`)).ok) break; } catch { /* starting */ }
    assert.ok(i < 90, "wrangler dev didn't start");
    await new Promise((r) => setTimeout(r, 1000));
  }

  // Public files need no sign-in.
  const manifest = await fetch(`${BASE}/public/manifest.webmanifest`);
  assert.equal((await manifest.json()).name, "Askesis");

  // Signed-out visitors get the home page, the login and sign-up pages and the files they need.
  const home = await call(null, "/");
  assert.equal(home.status, 200);
  assert.match(home.text, /href="\/signup"/, "the home page offers sign-up");
  assert.doesNotMatch(home.text, /id="nav"/, "the home page isn't the tracker");
  for (const path of ["/login", "/signup", "/forgot", "/privacy", "/login.js", "/style.css", "/home.css", "/favicon.png", "/public/icon-192.png", "/public/shots/week.png"]) {
    assert.equal((await call(null, path)).status, 200, path);
  }
  assert.match((await call(null, "/signup")).text, /id="login"/, "sign-up is the login page in another mode");
  assert.deepEqual((await call(null, "/api/config")).json, { turnstile: "1x00000000000000000000AA", signup: true });
  for (const path of ["/app.js", "/sw.js", "/index.html"]) assert.equal((await call(null, path)).status, 302, path);
  for (const cookie of [null, "__Host-askesis=", "__Host-askesis=guess"]) assert.equal((await call(cookie, "/api/state")).status, 401);
  assert.equal((await call(null, "/api/admin/add", { username: "sneaky" })).status, 401);

  // Eric sets his password with his link and is the admin.
  assert.equal((await setup(ericCode, "short")).status, 400, "passwords need 10 characters");
  assert.equal((await setup("guess", "long enough password")).status, 400);
  const ericSetup = await setup(ericCode, "erics long password");
  assert.equal(ericSetup.status, 200);
  assert.equal(ericSetup.json.username, "eric");
  assert.match(ericSetup.res.headers.get("Set-Cookie"), /HttpOnly; Secure; SameSite=Lax/);
  assert.equal((await setup(ericCode, "erics long password")).status, 400, "a link works once");
  const ERIC = ericSetup.cookie;
  let eric = await call(ERIC, "/api/state");
  assert.equal(eric.status, 200);
  assert.deepEqual([eric.json.me.admin, eric.json.me.username, eric.json.me.email], [true, "eric", "admin@example.com"]);

  // Eric adds Bob and hands him a setup link.
  assert.equal((await call(ERIC, "/api/admin/add", { username: "Bad Name!" })).status, 400);
  const added = await call(ERIC, "/api/admin/add", { username: " Bob " });
  assert.equal(added.status, 200);
  assert.match(added.json.link, /\/login#[A-Za-z0-9_-]{32}$/);
  assert.ok(added.json.users.some((u) => u.username === BOB && !u.ready), "Bob is listed, not set up yet");
  assert.equal((await call(ERIC, "/api/admin/add", { username: "bob" })).status, 400, "usernames are unique");
  const bobSetup = await setup(added.json.link.split("#")[1], "bobs long password");
  assert.equal(bobSetup.status, 200);
  const BOB_COOKIE = bobSetup.cookie;

  let bob = await call(BOB_COOKIE, "/api/state");
  assert.equal(bob.status, 200);
  assert.equal(bob.json.me.admin, false);
  assert.deepEqual(bob.json.habits, ["Read", "Exercise", "Meditate", "Journal", "Walk"], "Bob starts with the starter habits");
  assert.deepEqual(bob.json.settings.block, [], "Bob's block starts empty");
  assert.ok((await call(ERIC, "/api/admin/users")).json.users.find((u) => u.username === BOB).ready, "Bob shows as set up");

  // Only the admin can manage people.
  const bobKey = BOB;
  assert.equal((await call(BOB_COOKIE, "/api/admin/add", { username: "friend" })).status, 403);
  assert.equal((await call(BOB_COOKIE, "/api/admin/users")).status, 403);
  assert.equal((await call(BOB_COOKIE, "/api/admin/link", { key: "admin@example.com" })).status, 403);
  assert.equal((await call(BOB_COOKIE, "/api/admin/remove", { key: "admin@example.com" })).status, 403);
  assert.equal((await call(ERIC, "/api/admin/remove", { key: "admin@example.com" })).status, 400, "the admin can't remove themselves");

  // Signing in, wrong passwords and requests from other sites.
  const wrong = await call(null, "/api/login", { username: "bob", password: "not his password" });
  const nobody = await call(null, "/api/login", { username: "nobody", password: "not his password" });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.json.error, nobody.json.error, "doesn't say which usernames exist");
  const bobAgain = await call(null, "/api/login", { username: "BOB", password: "bobs long password" });
  assert.equal(bobAgain.status, 200);
  assert.equal((await call(bobAgain.cookie, "/api/logout", {})).status, 200);
  assert.equal((await call(bobAgain.cookie, "/api/state")).status, 401, "signing out ends that session");
  assert.equal((await call(BOB_COOKIE, "/api/state")).status, 200, "and only that one");
  for (const path of ["/api/login", "/api/setup", "/api/toggle", "/api/admin/add"]) {
    assert.equal((await call(ERIC, path, {}, { Origin: "https://evil.example" })).status, 403, path);
    assert.equal((await call(ERIC, path, {}, { "Content-Type": "text/plain" })).status, 403, path);
  }

  // Bob edits his own habits.
  assert.equal((await call(BOB_COOKIE, "/api/habits/add", { name: "Practice piano" })).status, 200);
  assert.equal((await call(BOB_COOKIE, "/api/habits/add", { name: "practice PIANO" })).status, 400, "duplicate names are refused");
  assert.match((await call(BOB_COOKIE, "/api/habits/add", { name: "" })).json.error, /needs a name/);
  await call(BOB_COOKIE, "/api/toggle", { habit: "Read" });
  bob = await call(BOB_COOKIE, "/api/habits/rename", { habit: "Read", name: "Reading" });
  assert.ok(today(bob.json).done.includes("Reading"), "renaming keeps today's check mark");
  bob = await call(BOB_COOKIE, "/api/habits/remove", { habit: "Walk" });
  bob = await call(BOB_COOKIE, "/api/habits/move", { habit: "Practice piano", step: -1 });
  assert.deepEqual(bob.json.habits, ["Reading", "Exercise", "Meditate", "Practice piano", "Journal"]);
  await call(BOB_COOKIE, "/api/toggle", { habit: "Practice piano" });

  // Bob can't use habits he doesn't have, even in his block.
  assert.equal((await call(BOB_COOKIE, "/api/toggle", { habit: "PhD" })).status, 400);
  assert.equal((await call(BOB_COOKIE, "/api/timer/start", { habit: "PhD" })).status, 400);
  bob = await call(BOB_COOKIE, "/api/settings", { block: [{ habit: "Practice piano", minutes: 15 }, { habit: "PhD", minutes: 30 }] });
  assert.deepEqual(bob.json.settings.block, [{ habit: "Practice piano", minutes: 15 }]);

  // Eric's data is untouched by Bob's.
  eric = await call(ERIC, "/api/state");
  assert.ok(!eric.json.habits.includes("Practice piano"));
  assert.ok(!today(eric.json).done.includes("Practice piano") && !today(eric.json).done.includes("Reading"));

  // Device keys: each one reaches only its owner's notifications.
  const noKey = await call(null, "/api/device/notifications");
  assert.equal(noKey.status, 401);
  assert.equal((await call(null, "/api/device/notifications", undefined, { Authorization: "Bearer ask_wrong" })).status, 401);
  const bobDevice = await call(BOB_COOKIE, "/api/devices/add", { name: "Bob's PC" });
  const ericDevice = await call(ERIC, "/api/devices/add", { name: "Eric's PC" });
  assert.match(bobDevice.json.key, /^ask_[A-Za-z0-9_-]{43}$/);
  const poll = async (key) => call(null, "/api/device/notifications", undefined, { Authorization: `Bearer ${key}` });
  assert.equal((await poll(bobDevice.json.key)).json.email, BOB);
  assert.deepEqual((await poll(bobDevice.json.key)).json.events, []);

  await call(BOB_COOKIE, "/api/notify/test", {});
  assert.deepEqual((await poll(bobDevice.json.key)).json.events, [{ kind: "test" }], "Bob's PC gets Bob's test");
  assert.deepEqual((await poll(bobDevice.json.key)).json.events, [], "each notification is collected once");
  assert.deepEqual((await poll(ericDevice.json.key)).json.events, [], "Eric's PC doesn't get Bob's test");

  // The minute-by-minute check nudges Bob, and only Bob.
  await call(BOB_COOKIE, "/api/settings", { block_start: "00:00", nudge_until: "23:59", block_days: [0, 1, 2, 3, 4, 5, 6],
    block: [{ habit: "Practice piano", minutes: 15 }, { habit: "Journal", minutes: 5 }] });
  // Piano is already checked off today, so the nudge should be for Journal.
  assert.equal((await fetch(`${BASE}/__scheduled`)).status, 200);
  const nudges = (await poll(bobDevice.json.key)).json.events;
  assert.deepEqual(nudges, [{ kind: "nudge", habit: "Journal", reminder: 0 }], "Bob is nudged for his next block habit");
  assert.deepEqual((await poll(ericDevice.json.key)).json.events, [], "Eric isn't nudged for Bob's block");

  // Web push subscriptions belong to whoever turned them on.
  const sub = { endpoint: "https://push.example.invalid/bob-1", keys: { p256dh: "BPk", auth: "x" }, label: "Bob's phone" };
  assert.equal((await call(BOB_COOKIE, "/api/push/subscribe", sub)).json.account.push.length, 1);
  assert.equal((await call(ERIC, "/api/account")).json.push.length, 0);
  assert.equal((await call(BOB_COOKIE, "/api/push/subscribe", { endpoint: "http://insecure.example/x", keys: sub.keys })).status, 400);

  // Removing a device key locks it out.
  await call(BOB_COOKIE, "/api/devices/remove", { id: bobDevice.json.account.devices[0].id });
  assert.equal((await poll(bobDevice.json.key)).status, 401);
  // Bob can't remove Eric's device.
  await call(BOB_COOKIE, "/api/devices/remove", { id: ericDevice.json.account.devices[0].id });
  assert.equal((await poll(ericDevice.json.key)).status, 200);

  // A new setup link replaces a forgotten password and signs out every device.
  const reset = await call(ERIC, "/api/admin/link", { key: bobKey });
  assert.equal((await setup(reset.json.link.split("#")[1], "bobs newer password")).status, 200);
  assert.equal((await call(BOB_COOKIE, "/api/state")).status, 401, "old devices are signed out");
  assert.equal((await call(null, "/api/login", { username: "bob", password: "bobs long password" })).status, 400, "the old password is dead");
  const BOB2 = (await call(null, "/api/login", { username: "bob", password: "bobs newer password" })).cookie;
  assert.ok((await call(BOB2, "/api/state")).json.habits.includes("Practice piano"), "his work is kept");

  // Guessing is cut off, even in parallel, while signed-in devices carry on.
  await Promise.all(Array.from({ length: 12 }, (_, i) => call(null, "/api/login", { username: "eric", password: `guess number ${i}` })));
  assert.match((await call(null, "/api/login", { username: "eric", password: "erics long password" })).json.error, /Too many/);
  assert.equal((await call(ERIC, "/api/state")).status, 200);

  // Removing Bob removes his account, sessions and data.
  await call(BOB2, "/api/devices/add", { name: "Second PC" });
  const removed = await call(ERIC, "/api/admin/remove", { key: bobKey });
  assert.ok(!removed.json.users.some((u) => u.username === BOB));
  assert.equal((await call(BOB2, "/api/state")).status, 401);
  const readded = await call(ERIC, "/api/admin/add", { username: "bob" });
  const BOB3 = (await setup(readded.json.link.split("#")[1], "bobs third password")).cookie;
  bob = await call(BOB3, "/api/state");
  assert.ok(!bob.json.habits.includes("Practice piano"), "someone added again starts fresh");
  assert.equal((await call(BOB3, "/api/account")).json.devices.length, 0, "their old devices are gone");

  // ---------- Open sign-up ----------
  // Cloudflare's test secret accepts this dummy token; a missing one is refused before Cloudflare is asked.
  const TOKEN = "XXXX.DUMMY.TOKEN.XXXX";
  const signup = (username, password, turnstile = TOKEN, ip = "203.0.113.7") =>
    call(null, "/api/signup", { username, password, turnstile }, { "CF-Connecting-IP": ip });
  assert.equal((await signup("carol", "long enough password", "")).status, 400, "the robot check is required");
  assert.equal((await signup("carol", "short")).status, 400);
  for (const name of ["eric", "ERIC", "admin", "x", "has space", "admin@example.com"]) {
    assert.equal((await signup(name, "long enough password")).status, 400, `${name} can't be taken`);
  }
  const carol = await signup("Carol", "carols long password");
  assert.equal(carol.status, 200, carol.text);
  assert.equal(carol.json.username, "carol");
  assert.match(carol.json.recovery, /^[0-9A-Z]{4}(-[0-9A-Z]{4}){4}$/);
  assert.match(carol.res.headers.get("Set-Cookie"), /HttpOnly; Secure; SameSite=Lax/);
  let CAROL = carol.cookie;
  let carolState = await call(CAROL, "/api/state");
  assert.equal(carolState.status, 200);
  assert.deepEqual(carolState.json.settings.block, [], "a new account has no nudges until it picks a block");
  assert.equal((await call(CAROL, "/api/admin/users")).status, 403, "sign-up doesn't make an admin");
  assert.ok((await call(ERIC, "/api/admin/users")).json.users.some((u) => u.username === "carol"), "the admin sees new accounts");
  assert.equal((await signup("carol", "another long password")).status, 400, "usernames are unique");
  assert.equal((await call(null, "/api/signup", { username: "dave", password: "long enough password", turnstile: TOKEN }, { Origin: "https://evil.example" })).status, 403);

  // Five new accounts a day per network.
  for (let i = 1; i <= 4; i++) assert.equal((await signup(`spam${i}`, "long enough password")).status, 200, `account ${i + 1}`);
  const sixth = await signup("spam5", "long enough password");
  assert.equal(sixth.status, 400);
  assert.match(sixth.json.error, /Too many new accounts/);
  assert.equal((await signup("spam5", "long enough password", TOKEN, "198.51.100.9")).status, 200, "another network can still sign up");

  // Recovery: a wrong code gets nowhere; the right one sets a new password, signs out everywhere and is used up.
  assert.equal((await call(null, "/api/recover", { username: "carol", code: "AAAA-BBBB-CCCC-DDDD-EEEE", password: "carols new password" })).status, 400);
  assert.equal((await call(null, "/api/recover", { username: "bob", code: "", password: "bobs new long password" })).status, 400, "no code, no recovery");
  const typed = carol.json.recovery.toLowerCase().replace(/-/g, " ");
  const recovered = await call(null, "/api/recover", { username: "carol", code: typed, password: "carols new password" });
  assert.equal(recovered.status, 200, recovered.text);
  assert.notEqual(recovered.json.recovery, carol.json.recovery);
  assert.equal((await call(CAROL, "/api/state")).status, 401, "recovery signs out other devices");
  assert.equal((await call(null, "/api/recover", { username: "carol", code: carol.json.recovery, password: "carols other password" })).status, 400, "a code works once");
  assert.equal((await call(null, "/api/login", { username: "carol", password: "carols long password" })).status, 400);
  CAROL = (await call(null, "/api/login", { username: "carol", password: "carols new password" })).cookie;

  // Account page: password changes, a new recovery code and deleting the account all need the password.
  assert.equal((await call(CAROL, "/api/account/password", { current: "wrong password!", password: "carols third password" })).status, 400);
  const changed = await call(CAROL, "/api/account/password", { current: "carols new password", password: "carols third password" });
  assert.equal(changed.status, 200);
  assert.equal((await call(CAROL, "/api/state")).status, 401, "the old session ends");
  CAROL = changed.cookie;
  assert.equal((await call(CAROL, "/api/state")).status, 200, "the new session works");
  assert.equal((await call(CAROL, "/api/account/recovery", { password: "nope nope nope" })).status, 400);
  const fresh = await call(CAROL, "/api/account/recovery", { password: "carols third password" });
  assert.match(fresh.json.recovery, /^[0-9A-Z]{4}(-[0-9A-Z]{4}){4}$/);
  assert.equal((await call(null, "/api/recover", { username: "carol", code: recovered.json.recovery, password: "carols fourth password" })).status, 400, "the replaced code is dead");
  assert.equal((await call(ERIC, "/api/account/delete", { password: "erics long password" })).status, 400, "the admin can't delete themselves");
  assert.equal((await call(CAROL, "/api/account/delete", { password: "wrong password!" })).status, 400);
  const deleted = await call(CAROL, "/api/account/delete", { password: "carols third password" });
  assert.equal(deleted.status, 200);
  assert.equal((await call(CAROL, "/api/state")).status, 401);
  assert.ok(!(await call(ERIC, "/api/admin/users")).json.users.some((u) => u.username === "carol"), "a deleted account is gone");
  assert.equal((await call(null, "/api/login", { username: "carol", password: "carols third password" })).status, 400);
  // The minute job still runs for everyone else after all that.
  assert.equal((await fetch(`${BASE}/__scheduled`)).status, 200);
  assert.equal((await call(ERIC, "/api/state")).status, 200);

  console.log("multi-user e2e verified");
} finally {
  stop();
  setTimeout(() => rmSync(persist, { recursive: true, force: true }), 1500);
}

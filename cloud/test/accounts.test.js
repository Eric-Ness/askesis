// Signing up, signing in, recovery codes, setup links and everything else that decides who gets in.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ORIGIN, PASSWORD, site } from "../testing/site.js";

const NEW = "another few words";
const WRONG = /username or password isn't right/;
const refused = async (b, path, body, message) => assert.match((await b.ask(path, body, 400)).error, message, JSON.stringify(body));

test("signing up signs you in, starts your tracker in your time zone and gives a recovery code", async (t) => {
  const s = site(t);
  const b = s.browser();
  assert.deepEqual(await b.ask("/api/config"), { turnstile: "site-key", signup: true });
  const { username, recovery } = await b.signUp("  Maya ");
  assert.equal(username, "maya");
  assert.match(recovery, /^([0-9A-HJKMNP-TV-Z]{4}-){4}[0-9A-HJKMNP-TV-Z]{4}$/);
  const state = await b.ask("/api/state");
  assert.equal(state.me.username, "maya");
  assert.equal(state.me.admin, false);
  assert.equal(state.settings.timezone, "UTC");
});

test("the session cookie can't be read by scripts or sent from other sites", async (t) => {
  const res = await site(t).browser().post("/api/signup", { username: "maya", password: PASSWORD, turnstile: "ok" });
  for (const part of ["__Host-askesis=", "HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) assert.ok(res.headers.get("Set-Cookie").includes(part), part);
});

test("the database holds no password, recovery code or session that could be used", async (t) => {
  const s = site(t);
  const b = s.browser();
  const { recovery } = await b.signUp("maya");
  const all = JSON.stringify(["users", "sessions", "setup_codes"].map((table) => s.rows(`SELECT * FROM ${table}`)));
  for (const secret of [PASSWORD, recovery, recovery.replaceAll("-", ""), b.cookie.split("=")[1]]) assert.ok(!all.includes(secret));
});

test("sign-up refuses bad names, weak passwords, taken names and robots", async (t) => {
  const s = site(t);
  await s.person("maya");
  const b = s.browser();
  const good = { username: "sam", password: PASSWORD, turnstile: "ok" };
  for (const username of ["", "a", "-sam", "sam smith", "sam@x.org", "x".repeat(31), 5]) await refused(b, "/api/signup", { ...good, username }, /Use 2 to 30/);
  for (const username of ["maya", "MAYA", "admin", "askesis"]) await refused(b, "/api/signup", { ...good, username }, /taken/);
  await refused(b, "/api/signup", { ...good, password: "short" }, /at least 10/);
  await refused(b, "/api/signup", { ...good, password: undefined }, /at least 10/);
  await refused(b, "/api/signup", { ...good, password: "x".repeat(129) }, /under 128/);
  await refused(b, "/api/signup", { ...good, turnstile: "" }, /not a robot/);
  for (const turnstile of ["fake", "offline"]) await refused(b, "/api/signup", { ...good, turnstile }, /didn't go through/);
  assert.equal(s.rows("SELECT * FROM users WHERE username = 'sam'").length, 0);
});

test("two people taking the same name at once: only one gets it", async (t) => {
  const s = site(t);
  const answers = await Promise.all([s.browser(), s.browser()].map((b) => b.post("/api/signup", { username: "maya", password: PASSWORD, turnstile: "ok" })));
  assert.deepEqual(answers.map((r) => r.status).sort(), [200, 400]);
  assert.match((await answers.find((r) => r.status === 400).json()).error, /taken/);
});

test("sign-up is closed without Turnstile", async (t) => {
  const b = site(t, { TURNSTILE_SECRET: undefined }).browser();
  assert.equal((await b.ask("/api/config")).signup, false);
  await refused(b, "/api/signup", { username: "maya", password: PASSWORD, turnstile: "ok" }, /isn't open yet/);
});

test("one network can make five accounts a day", async (t) => {
  const s = site(t);
  for (let i = 0; i < 5; i++) await s.browser("9.9.9.9").signUp(`person${i}`);
  await refused(s.browser("9.9.9.9"), "/api/signup", { username: "sixth", password: PASSWORD, turnstile: "ok" }, /from this network today/);
  await s.browser().signUp("elsewhere");
  s.at("2026-12-01T09:00:01Z");
  await s.browser("9.9.9.9").signUp("sixth");
});

test("signing in needs the right name and password, and doesn't say which was wrong", async (t) => {
  const s = site(t);
  await s.person("maya");
  const b = s.browser();
  for (const body of [{ username: "maya", password: "wrong" }, { username: "nobody", password: PASSWORD }, { username: "maya" }, { password: PASSWORD }, {},
    { username: "maya", password: "x".repeat(129) }]) await refused(b, "/api/login", body, WRONG);
  assert.equal(b.cookie, "");
  await b.ask("/api/login", { username: " MAYA ", password: PASSWORD });
  assert.equal((await b.ask("/api/state")).me.username, "maya");
});

test("eight wrong tries means a 15-minute wait, but only for that person from that address", async (t) => {
  const s = site(t);
  await s.person("maya");
  await s.person("sam");
  const b = s.browser();
  for (let i = 0; i < 8; i++) await refused(b, "/api/login", { username: "maya", password: "wrong" }, WRONG);
  await refused(b, "/api/login", { username: "maya", password: PASSWORD }, /Too many tries/);
  await b.ask("/api/login", { username: "sam", password: PASSWORD });
  await s.browser().ask("/api/login", { username: "maya", password: PASSWORD });
  s.at("09:16");
  await b.ask("/api/login", { username: "maya", password: PASSWORD });
});

test("signing in clears the count, so an odd typo never locks you out", async (t) => {
  const s = site(t);
  await s.person("maya");
  const b = s.browser();
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < 6; i++) await refused(b, "/api/login", { username: "maya", password: "wrong" }, WRONG);
    await b.ask("/api/login", { username: "maya", password: PASSWORD });
  }
});

test("signing out ends the session itself, not just the cookie", async (t) => {
  const s = site(t);
  const b = await s.person("maya");
  const old = b.cookie;
  await b.ask("/api/logout", {});
  assert.equal(b.cookie, "");
  b.cookie = old;
  await b.ask("/api/state", undefined, 401);
});

test("a session lasts 60 days, and the nightly tidy-up removes it", async (t) => {
  const s = site(t);
  const b = await s.person("maya");
  s.at("2027-01-29T08:59:00Z");
  await b.ask("/api/state");
  s.at("2027-01-29T09:00:01Z");
  await b.ask("/api/state", undefined, 401);
  await s.minute();
  assert.equal(s.rows("SELECT * FROM sessions").length, 0);
});

test("a recovery code sets a new password once, however it's typed", async (t) => {
  const s = site(t);
  const b = s.browser();
  const { recovery } = await b.signUp("maya");
  const other = s.browser();
  const typed = recovery.toLowerCase().replaceAll("-", " ").replaceAll("0", "o").replaceAll("1", "l");
  await refused(other, "/api/recover", { username: "maya", code: "AAAA-BBBB-CCCC-DDDD-EEEE", password: NEW }, /don't match/);
  await refused(other, "/api/recover", { username: "nobody", code: recovery, password: NEW }, /don't match/);
  await refused(other, "/api/recover", { username: "maya", code: recovery, password: "short" }, /at least 10/);
  const next = await other.ask("/api/recover", { username: "Maya", code: typed, password: NEW });
  assert.notEqual(next.recovery, recovery);
  assert.equal((await other.ask("/api/state")).me.username, "maya");
  await b.ask("/api/state", undefined, 401);
  await refused(s.browser(), "/api/recover", { username: "maya", code: recovery, password: PASSWORD }, /don't match/);
  await refused(s.browser(), "/api/login", { username: "maya", password: PASSWORD }, WRONG);
  await s.browser().ask("/api/login", { username: "maya", password: NEW });
});

test("recovery codes can't be guessed at speed", async (t) => {
  const s = site(t);
  await s.person("maya");
  const b = s.browser();
  for (let i = 0; i < 10; i++) await refused(b, "/api/recover", { username: "maya", code: `${i}`, password: NEW }, /don't match/);
  await refused(b, "/api/recover", { username: "maya", code: "x", password: NEW }, /Too many tries/);
});

test("changing your password needs the old one and signs out your other devices", async (t) => {
  const s = site(t);
  const b = await s.person("maya");
  const phone = s.browser();
  await phone.ask("/api/login", { username: "maya", password: PASSWORD });
  await refused(b, "/api/account/password", { current: "wrong", password: NEW }, /isn't right/);
  await refused(b, "/api/account/password", { password: NEW }, /isn't right/);
  await refused(b, "/api/account/password", { current: PASSWORD, password: "short" }, /at least 10/);
  await phone.ask("/api/state");
  await b.ask("/api/account/password", { current: PASSWORD, password: NEW });
  await b.ask("/api/state");
  await phone.ask("/api/state", undefined, 401);
  await phone.ask("/api/login", { username: "maya", password: NEW });
});

test("a new recovery code replaces the old one", async (t) => {
  const s = site(t);
  const b = s.browser();
  const first = (await b.signUp("maya")).recovery;
  await refused(b, "/api/account/recovery", { password: "wrong" }, /isn't right/);
  const { recovery } = await b.ask("/api/account/recovery", { password: PASSWORD });
  await refused(s.browser(), "/api/recover", { username: "maya", code: first, password: NEW }, /don't match/);
  await s.browser().ask("/api/recover", { username: "maya", code: recovery, password: NEW });
});

test("deleting your account needs your password and leaves nothing of yours, and everything of others", async (t) => {
  const s = site(t);
  const b = await s.person("maya");
  const sam = await s.person("sam");
  for (const person of [b, sam]) {
    await person.ask("/api/devices/add", { name: "PC" });
    await person.ask("/api/notify/test", {});
  }
  await refused(b, "/api/account/delete", { password: "wrong" }, /isn't right/);
  await b.ask("/api/state");
  await b.ask("/api/account/delete", { password: PASSWORD });
  assert.equal(b.cookie, "");
  for (const table of ["users", "user_state", "sessions", "devices", "outbox"]) {
    assert.equal(s.rows(`SELECT * FROM ${table} WHERE email = 'maya'`).length, 0, table);
    assert.equal(s.rows(`SELECT * FROM ${table} WHERE email = 'sam'`).length, 1, table);
  }
  await b.signUp("maya");
});

test("the admin adds people with a link that works once, for three days", async (t) => {
  const s = site(t);
  const admin = await s.admin();
  const { link, for: who, users } = await admin.ask("/api/admin/add", { username: " Lee " });
  assert.equal(who, "lee");
  assert.ok(link.startsWith(`${ORIGIN}/login#`));
  assert.deepEqual(users.map((u) => [u.username, u.ready, u.admin]).sort(), [["eric", true, true], ["lee", false, false]]);
  const code = link.split("#")[1];
  const b = s.browser();
  await refused(b, "/api/setup", { code, password: "short" }, /at least 10/);
  await refused(b, "/api/setup", { code, password: "x".repeat(129) }, /under 128/);
  await refused(b, "/api/setup", { password: PASSWORD }, /used or has expired/);
  assert.deepEqual(await b.ask("/api/setup", { code, password: PASSWORD }), { username: "lee" });
  assert.equal((await b.ask("/api/state")).me.username, "lee");
  await refused(s.browser(), "/api/setup", { code, password: NEW }, /used or has expired/);

  const late = (await admin.ask("/api/admin/link", { key: "lee" })).link.split("#")[1];
  s.at("2026-12-03T09:00:01Z");
  await refused(b, "/api/setup", { code: late, password: NEW }, /used or has expired/);
  const again = (await admin.ask("/api/admin/link", { key: "lee" })).link.split("#")[1];
  await s.browser().ask("/api/setup", { code: again, password: NEW });
  await b.ask("/api/state", undefined, 401);
});

test("a newer setup link cancels the older one", async (t) => {
  const s = site(t);
  const admin = await s.admin();
  const first = (await admin.ask("/api/admin/add", { username: "lee" })).link.split("#")[1];
  await admin.ask("/api/admin/link", { key: "lee" });
  await refused(s.browser(), "/api/setup", { code: first, password: PASSWORD }, /used or has expired/);
});

test("the admin can remove people, but not the admin account", async (t) => {
  const s = site(t);
  const admin = await s.admin();
  const b = await s.person("maya");
  await refused(admin, "/api/admin/add", { username: "maya" }, /taken/);
  await refused(admin, "/api/admin/add", { username: "no spaces" }, /Use 2 to 30/);
  await refused(admin, "/api/admin/add", {}, /Use 2 to 30/);
  await refused(admin, "/api/admin/remove", { key: "admin@example.com" }, /can't be removed/);
  await refused(admin, "/api/admin/remove", { key: "nobody" }, /No such person/);
  await refused(admin, "/api/admin/remove", {}, /No such person/);
  await refused(admin, "/api/account/delete", { password: PASSWORD }, /can't be deleted here/);
  await admin.ask("/api/admin/other", { key: "maya" }, 404);
  assert.equal((await admin.ask("/api/admin/remove", { key: "maya" })).users.length, 1);
  await b.ask("/api/state", undefined, 401);
});

test("nobody else can use the admin's tools", async (t) => {
  const s = site(t);
  const b = await s.person("maya");
  await s.person("sam");
  await b.ask("/api/admin/users", undefined, 403);
  for (const path of ["add", "link", "remove"]) await b.ask(`/api/admin/${path}`, { key: "sam", username: "x1" }, 403);
  assert.equal(s.rows("SELECT * FROM users WHERE username = 'sam'").length, 1);
});

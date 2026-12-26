// The Worker's tracker, notifications, Windows app and page addresses.
import assert from "node:assert/strict";
import { test } from "node:test";
import { b64urlDecode } from "../src/push.js";
import { ORIGIN, site, subscription, vapidPublic } from "../testing/site.js";

const TODAY = "2026-11-30";
const BLOCK = { block_start: "10:30", nudge_until: "17:00", block: [{ habit: "Read", minutes: 20 }, { habit: "Walk", minutes: 30 }] };

// Someone whose habits are Read, Walk and Sing, with Read and Walk in a block at 10:30.
async function blocked(s, name = "maya") {
  const b = await s.person(name);
  for (const habit of (await b.ask("/api/state")).habits) await b.ask("/api/habits/remove", { habit });
  for (const habit of ["Read", "Walk", "Sing"]) await b.ask("/api/habits/add", { name: habit });
  await b.ask("/api/settings", BLOCK);
  return b;
}
const outbox = (s) => s.rows("SELECT event FROM outbox ORDER BY id").map((r) => JSON.parse(r.event));

test("the tracker: ticking, timers and skipping", async (t) => {
  const s = site(t);
  const b = await blocked(s);
  assert.deepEqual((await b.ask("/api/toggle", { habit: "Sing" })).days[TODAY].done, ["Sing"]);
  assert.deepEqual((await b.ask("/api/toggle", { habit: "Sing" })).days[TODAY].done, []);
  assert.deepEqual((await b.ask("/api/toggle", { habit: "Sing", date: "2026-11-28" })).days["2026-11-28"].done, ["Sing"]);
  assert.equal((await b.ask("/api/timer/start", { habit: "Read" })).timer.minutes, 20);
  assert.equal((await b.ask("/api/timer/start", { habit: "Read", minutes: 5 })).timer.minutes, 5);
  assert.equal((await b.ask("/api/timer/start", { habit: "Read", minutes: 999 })).timer.minutes, 20, "an odd length is ignored");
  assert.ok((await b.ask("/api/timer/pause", {})).timer.paused);
  assert.ok(!(await b.ask("/api/timer/resume", {})).timer.paused);
  assert.equal((await b.ask("/api/timer/stop", {})).timer, null);
  const state = await b.ask("/api/skip", { habit: "Read" });
  assert.deepEqual([state.next, state.days[TODAY].skipped], ["Walk", ["Read"]]);
});

test("habits: adding, renaming, moving and removing, with problems explained", async (t) => {
  const b = await blocked(site(t));
  assert.deepEqual((await b.ask("/api/habits/move", { habit: "Sing", step: -1 })).habits, ["Read", "Sing", "Walk"]);
  assert.deepEqual((await b.ask("/api/habits/move", { habit: "Read", step: 1 })).habits, ["Sing", "Read", "Walk"]);
  assert.deepEqual((await b.ask("/api/habits/rename", { habit: "Sing", name: "Choir" })).habits, ["Choir", "Read", "Walk"]);
  assert.match((await b.ask("/api/habits/add", { name: "read" }, 400)).error, /already/);
  for (const path of ["toggle", "timer/start", "skip"]) assert.match((await b.ask(`/api/${path}`, { habit: "Nope" }, 400)).error, /Unknown habit/);
});

test("nobody sees or changes anyone else's tracker", async (t) => {
  const s = site(t);
  const maya = await blocked(s);
  const sam = await s.person("sam");
  await maya.ask("/api/toggle", { habit: "Sing" });
  const [device] = (await maya.ask("/api/devices/add", { name: "PC" })).account.devices;
  const sub = await subscription();
  const { account } = await maya.ask("/api/push/subscribe", sub);
  assert.deepEqual((await sam.ask("/api/state")).days[TODAY].done, []);
  await sam.ask("/api/devices/remove", { id: device.id });
  await sam.ask("/api/push/remove", { id: account.push[0].id, endpoint: sub.endpoint });
  const after = await maya.ask("/api/account");
  assert.deepEqual([after.devices.length, after.push.length], [1, 1]);
});

test("odd requests are refused", async (t) => {
  const s = site(t);
  const b = await s.person("maya");
  for (const body of ["not json", "5", '"text"']) assert.equal((await b.post("/api/toggle", body)).status, 400, body);
  assert.equal((await b.post("/api/login", "not json")).status, 400);
  assert.equal((await b.post("/api/nothing", "null")).status, 404);
  assert.equal((await b.fetch("/api/nothing")).status, 404);
  assert.equal((await b.post("/api/account/nothing")).status, 404);
  assert.equal((await b.post("/api/toggle", {}, { "Content-Length": "20001" })).status, 413);
});

test("only Askesis's own pages can make changes", async (t) => {
  const s = site(t);
  const b = await s.person("maya");
  for (const headers of [{ Origin: "https://evil.example" }, { Origin: "null" }, { "Content-Type": "text/plain" }]) {
    for (const path of ["/api/habits/add", "/api/login", "/api/logout"]) assert.equal((await b.post(path, { name: "x" }, headers)).status, 403, path);
  }
  await b.ask("/api/state");
});

test("the once-a-minute job nudges, reminds and finishes timers", async (t) => {
  const s = site(t);
  const b = await blocked(s);
  await s.minute("10:29");
  assert.deepEqual(outbox(s), []);
  await s.minute("10:30");
  await s.minute("10:31");
  assert.deepEqual(outbox(s), [{ kind: "nudge", habit: "Read", reminder: 0 }]);
  await s.minute("10:45");
  assert.equal(outbox(s).at(-1).reminder, 1);
  s.at("10:46");
  await b.ask("/api/timer/start", { habit: "Read" });
  await s.minute("11:06");
  assert.deepEqual(outbox(s).at(-1), { kind: "finished", habit: "Read", next: "Walk" });
  assert.deepEqual((await b.ask("/api/state")).days[TODAY].done, ["Read"]);
});

test("a timer left paused overnight is cleared, without a notification", async (t) => {
  const s = site(t);
  const b = await blocked(s);
  await b.ask("/api/timer/start", { habit: "Sing" });
  await b.ask("/api/timer/pause", {});
  await s.minute("2026-12-01T00:01:00Z");
  assert.equal(JSON.parse(s.rows("SELECT data FROM user_state")[0].data).timer, null);
  assert.deepEqual(outbox(s), []);
});

test("one person's broken data doesn't stop everyone else's nudges", async (t) => {
  const s = site(t);
  await blocked(s, "aaa");
  await blocked(s, "maya");
  await s.env.DB.prepare(`UPDATE user_state SET data = '{"habits":[],"settings":{"timezone":"Nowhere/Else"},"days":{},"timer":null}' WHERE email = 'aaa'`).run();
  const error = t.mock.method(console, "error", () => {});
  await s.minute("10:30");
  assert.equal(error.mock.callCount(), 1);
  assert.deepEqual(s.rows("SELECT email FROM outbox"), [{ email: "maya" }]);
});

test("a save that lost a race is done again on the newer data, and gives up in the end", async (t) => {
  const s = site(t);
  const b = await blocked(s);
  const { prepare } = s.env.DB;
  let clashes = 1;
  s.env.DB.prepare = (sql) => {
    // Someone else saves just before this save.
    if (sql.startsWith("UPDATE user_state SET data") && clashes-- > 0) prepare("UPDATE user_state SET version = version + 1").run();
    return prepare(sql);
  };
  assert.deepEqual((await b.ask("/api/toggle", { habit: "Sing" })).days[TODAY].done, ["Sing"]);
  clashes = 5;
  await assert.rejects(b.ask("/api/toggle", { habit: "Sing" }), /state was busy/);
});

test("missing tracker data starts fresh instead of failing", async (t) => {
  const s = site(t);
  const b = await s.person("maya");
  await s.env.DB.prepare("DELETE FROM user_state").run();
  assert.ok((await b.ask("/api/state")).habits.length);
});

// --- Notifications ---

test("push: a nudge reaches the browser, readable only by it and signed by Askesis", async (t) => {
  const s = site(t);
  const b = await blocked(s);
  const sub = await subscription();
  assert.equal((await b.ask("/api/push/subscribe", { ...sub, label: "Mac, Safari" })).account.push[0].label, "Mac, Safari");
  await s.minute("10:30");
  const [{ url, headers, body }] = s.sent;
  assert.equal(url, sub.endpoint);
  const message = await sub.read(body);
  assert.deepEqual([message.title, message.body], ["Time for Read", "Just 20 minutes. Start the timer and it counts."]);
  assert.equal(message.start, `${ORIGIN}/start?habit=Read`);
  await assert.rejects(async () => (await subscription()).read(body));

  const [, token, key] = /^vapid t=(.+), k=(.+)$/.exec(headers.Authorization);
  assert.equal(key, s.env.VAPID_PUBLIC_KEY);
  const [head, claims, mark] = token.split(".");
  assert.ok(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, vapidPublic, b64urlDecode(mark), new TextEncoder().encode(`${head}.${claims}`)));
  const { aud, exp } = JSON.parse(Buffer.from(b64urlDecode(claims)));
  assert.equal(aud, "https://push.example");
  assert.ok(exp * 1000 > Date.now() && exp * 1000 <= Date.now() + 86400000);
});

test("push: the words for each kind of notification", async (t) => {
  const s = site(t);
  const b = await blocked(s);
  const sub = await subscription();
  await b.ask("/api/push/subscribe", sub);
  const last = async () => sub.read(s.sent.at(-1).body);
  await b.ask("/api/notify/test", {});
  assert.equal((await last()).title, "Askesis test");
  await s.minute("10:30");
  await s.minute("10:45");
  assert.equal((await last()).title, "Still time for Read");
  await b.ask("/api/timer/start", { habit: "Read" });
  await s.minute("11:05");
  const next = await last();
  assert.deepEqual([next.title, next.body, next.actions.map((a) => a.title)], ["Read done ✓", "Next up: Walk, 30 minutes.", ["Start Walk", "Skip"]]);
  await b.ask("/api/timer/start", { habit: "Walk" });
  await s.minute("11:35");
  assert.equal((await last()).body, "That's the block finished.");
  await b.ask("/api/timer/start", { habit: "Sing", minutes: 1 });
  await s.minute("11:36");
  assert.equal((await last()).body, "Checked off for today.");
});

test("push: a browser that unsubscribed is forgotten, one that failed is kept", async (t) => {
  const s = site(t);
  const b = await s.person("maya");
  await b.ask("/api/push/subscribe", await subscription());
  for (const [status, left] of [[500, 1], ["offline", 1], [410, 0]]) {
    s.pushStatus = status;
    await b.ask("/api/notify/test", {});
    assert.equal(s.rows("SELECT * FROM push_subscriptions").length, left, String(status));
  }
});

test("push: without a key pair, Windows apps still get everything", async (t) => {
  const s = site(t, { VAPID_PRIVATE_KEY: undefined, VAPID_PUBLIC_KEY: undefined });
  const b = await s.person("maya");
  await b.ask("/api/push/subscribe", await subscription());
  await b.ask("/api/notify/test", {});
  assert.deepEqual([s.sent.length, outbox(s).length, (await b.ask("/api/account")).vapid_public_key], [0, 1, null]);
});

test("push subscriptions are checked, limited and removed", async (t) => {
  const s = site(t);
  const b = await s.person("maya");
  const sub = await subscription();
  for (const bad of [{}, { endpoint: "http://push.example/x", keys: sub.keys }, { endpoint: sub.endpoint }, { endpoint: `https://${"x".repeat(2000)}`, keys: sub.keys }]) await b.ask("/api/push/subscribe", bad, 400);
  for (let i = 0; i < 10; i++) await b.ask("/api/push/subscribe", { ...sub, endpoint: `https://push.example/${i}` });
  assert.match((await b.ask("/api/push/subscribe", { ...sub, endpoint: "https://push.example/more" }, 400)).error, /up to 10/);
  const { account } = await b.ask("/api/push/subscribe", { ...sub, endpoint: "https://push.example/3", label: "New name" });
  assert.equal(account.push.length, 10);
  await b.ask("/api/push/remove", { id: account.push[0].id });
  assert.equal((await b.ask("/api/push/remove", { endpoint: "https://push.example/3" })).account.push.length, 8);
});

test("the same browser signed in as someone else moves to them", async (t) => {
  const s = site(t);
  const sub = await subscription();
  await (await s.person("maya")).ask("/api/push/subscribe", sub);
  await (await s.person("sam")).ask("/api/push/subscribe", sub);
  assert.deepEqual(s.rows("SELECT email FROM push_subscriptions"), [{ email: "sam" }]);
});

test("setting up at the new address retires the same kind of device from the old one", async (t) => {
  const s = site(t);
  const b = await s.person("maya");
  for (const label of ["iPhone, Safari", "Mac, Chrome", null]) {
    await s.env.DB.prepare("INSERT INTO push_subscriptions (email, endpoint, p256dh, auth, label, created) VALUES ('maya', ?, 'x', 'x', ?, 'x')").bind(`https://old/${label}`, label).run();
  }
  const { account } = await b.ask("/api/push/subscribe", { ...(await subscription()), label: "iPhone (home screen app)" });
  assert.deepEqual(account.push.map((p) => p.label), ["Mac, Chrome", null, "iPhone (home screen app)"]);
});

// --- The Windows app ---

test("a Windows app collects each nudge once, with its own key", async (t) => {
  const s = site(t);
  const b = await blocked(s);
  await b.ask("/api/notify/test", {});
  const { key, account } = await b.ask("/api/devices/add", { name: "  Desk PC " });
  assert.equal(account.devices[0].name, "Desk PC");
  assert.ok(!JSON.stringify(s.rows("SELECT * FROM devices")).includes(key));
  const pc = s.browser();
  const collect = async (path = "notifications", token = key) => pc.fetch(`/api/device/${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const events = async () => (await (await collect()).json()).events;
  assert.deepEqual(await events(), [], "nothing from before it was connected");
  await s.minute("10:30");
  assert.deepEqual(await events(), [{ kind: "nudge", habit: "Read", reminder: 0 }]);
  assert.deepEqual(await events(), []);
  await s.minute("10:45");
  s.at("10:56");
  assert.deepEqual(await events(), [], "too old to be worth showing");
  s.at("2026-12-01T10:57:00Z");
  await events();
  assert.deepEqual(outbox(s), [], "collected ones are cleared after a day");

  assert.equal((await collect("other")).status, 404);
  assert.equal((await collect("notifications", "ask_wrong")).status, 401);
  assert.equal((await pc.fetch("/api/device/notifications")).status, 401);
  await b.ask("/api/devices/remove", { id: account.devices[0].id });
  assert.equal((await collect()).status, 401);
});

test("up to ten Windows PCs", async (t) => {
  const b = await site(t).person("maya");
  for (let i = 0; i < 10; i++) await b.ask("/api/devices/add", {});
  assert.match((await b.ask("/api/devices/add", {}, 400)).error, /up to 10/);
  assert.equal((await b.ask("/api/account")).devices[0].name, "Windows PC");
});

// --- Addresses ---

test("signed out: the home page and what the sign-in pages need, nothing else", async (t) => {
  const b = site(t).browser();
  const body = async (path, options) => (await b.fetch(path, options)).text();
  assert.equal(await body("/"), "file /home");
  for (const path of ["/login", "/login.js", "/style.css", "/privacy", "/public/icon-192.png"]) assert.equal(await body(path), `file ${path}`);
  for (const path of ["/signup", "/forgot"]) assert.equal(await body(path), "file /login");
  assert.equal((await b.fetch("/public/download/Askesis.exe", { method: "HEAD" })).status, 200);
  for (const path of ["/app.js", "/index.html", "/start?habit=Read"]) {
    const res = await b.fetch(path);
    assert.deepEqual([res.status, res.headers.get("Location")], [302, "/login"], path);
  }
  assert.equal((await b.fetch("/api/state")).status, 401);
});

test("signed in: the tracker, and the notification buttons' links", async (t) => {
  const s = site(t);
  const b = await blocked(s);
  assert.equal(await (await b.fetch("/")).text(), "file /");
  const res = await b.fetch("/start?habit=Read");
  assert.deepEqual([res.status, res.headers.get("Location")], [303, `${ORIGIN}/`]);
  assert.equal((await b.ask("/api/state")).timer.habit, "Read");
  await b.ask("/api/timer/stop", {});
  await b.fetch("/skip?habit=Read");
  await b.fetch("/start?habit=Nope");
  const state = await b.ask("/api/state");
  assert.deepEqual([state.next, state.timer], ["Walk", null]);
  await s.settle();
});

test("the old address and www. keep installed copies working and send everyone else on", async (t) => {
  const s = site(t);
  const b = await s.person("maya");
  const { key } = await b.ask("/api/devices/add", {});
  const old = (path, options) => b.fetch(`https://akesisapp.com${path}`, options);
  assert.equal((await old("/api/device/notifications", { headers: { Authorization: `Bearer ${key}` } })).status, 200);
  assert.equal(await (await old("/sw.js")).text(), "file /sw.js");
  assert.equal((await old("/api/state")).status, 401);
  for (const host of ["https://akesisapp.com", "https://www.askesisapp.org"]) {
    const res = await b.fetch(`${host}/login?x=1`);
    assert.deepEqual([res.status, res.headers.get("Location")], [301, `${ORIGIN}/login?x=1`]);
  }
});

test("without its PEPPER secret, only Windows apps are answered", async (t) => {
  const b = site(t, { PEPPER: undefined }).browser();
  assert.equal((await b.fetch("/")).status, 503);
  assert.equal((await b.fetch("/api/device/notifications")).status, 401);
});

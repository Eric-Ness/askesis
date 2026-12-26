// The tracker page, clicked through as a person would, against the real Worker.
import assert from "node:assert/strict";
import { test } from "node:test";
import { openPage } from "../testing/page.js";
import { ORIGIN, PASSWORD, site, subscription } from "../testing/site.js";

const NEW = "another few words";

// Someone with the habits Read, Walk and Sing, and Read then Walk in a block at 10:30.
async function open(t, options = {}) {
  const s = options.s ?? site(t);
  const b = options.b ?? await s.person("maya");
  if (!options.b) {
    for (const habit of (await b.ask("/api/state")).habits) await b.ask("/api/habits/remove", { habit });
    for (const habit of ["Read", "Walk", "Sing"]) await b.ask("/api/habits/add", { name: habit });
    await b.ask("/api/settings", { block_start: "10:30", nudge_until: "17:00", block: [{ habit: "Read", minutes: 20 }, { habit: "Walk", minutes: 30 }], ...options.settings });
  }
  await options.before?.(b, s);
  const p = await openPage(t, "index", b, options);
  return Object.assign(p, { s, b, state: () => b.ask("/api/state") });
}
const block = (p) => p.all("#block-field .block-row").map((row) => `${row.querySelector(".block-habit").textContent} ${row.querySelector(".block-time").textContent}`);
const habits = (p) => p.all("#habit-list input").map((i) => i.value);

test("each part of the menu opens its page, and an unknown one opens the week", async (t) => {
  const p = await open(t, { path: "/#nowhere" });
  const titles = { today: "Today", week: "This week", habits: "Habits", block: "Daily block", notifications: "Notifications", account: "Account" };
  assert.equal(p.text("#view-title"), "This week");
  for (const [view, title] of Object.entries(titles)) {
    await p.go(view);
    assert.equal(p.text("#view-title"), title);
    assert.deepEqual(p.all("section.view").filter((v) => !v.hidden).map((v) => v.dataset.view), [view]);
    assert.equal(p.text("#nav [aria-current]").split(" ")[0], title.split(" ")[0]);
  }
  await p.go("people");
  assert.equal(p.text("#view-title"), "This week", "only the admin has People");
  assert.equal(p.text("#me"), "maya");
  assert.deepEqual([p.text("#nav-today"), p.text("#nav-habits"), p.text("#nav-block")], ["0/3", "3", "10:30"]);
});

test("the week: ticking a day, starting a timer and looking at other weeks", async (t) => {
  const p = await open(t);
  assert.match(p.text("#week-label"), /30 to .*6$/);
  await p.click("Sing, Monday, November 30");
  assert.deepEqual((await p.state()).days["2026-11-30"].done, ["Sing"]);
  assert.equal(p.button("Sing, Monday, November 30").getAttribute("aria-pressed"), "true");
  assert.match(p.text("#grid tbody tr:last-child .week-col"), /1\/7/);
  await p.b.ask("/api/skip", { habit: "Read" });
  await p.pass(15000);
  assert.equal(p.button("Read, Monday, November 30").textContent, "skip");
  await p.click("Previous week");
  assert.match(p.text("#week-label"), /\(earlier\)$/);
  await p.click("Read, Friday, November 27");
  assert.deepEqual((await p.state()).days["2026-11-27"].done, ["Read"]);
  await p.click("Today", ".week-nav");
  await p.click("Next week");
  assert.match(p.text("#week-label"), /\(ahead\)$/);
  await p.click("Start Sing timer");
  assert.equal((await p.state()).timer.habit, "Sing");
});

test("today: the block in order, then everything else", async (t) => {
  const p = await open(t, { path: "/#today" });
  assert.equal(p.text("#checklist h2"), "Daily block, 10:30 to 11:20");
  assert.deepEqual(p.all("#checklist .hint").map((h) => h.textContent), ["10:30 to 10:50", "10:50 to 11:20"]);
  assert.deepEqual(p.all("#checklist .tile").map((b) => b.textContent), ["Sing"]);
  assert.match(p.text("#now"), /^Block starts at 10:30Read/);
  p.s.at("10:35");
  await p.pass(15000);
  assert.match(p.text("#now"), /^Up nextReadRead → Walk/);
  await p.click("Skip today", "#now");
  assert.match(p.text("#now"), /^Up nextWalkRead \(skipped\) → Walk/);
  assert.match(p.text("#checklist"), /ReadSkipped today/);
  await p.click("Walk: not done");
  assert.match(p.text("#now"), /Block finishedRead \(skipped\) → Walk ✓/);
  await p.click("Sing", ".tiles");
  assert.equal(p.text("#nav-today"), "2/3");
  await p.click("Start 20 min", "#checklist");
  assert.match(p.text("#checklist"), /ReadTimer running/);
});

test("today without a block, and on a day the block is off", async (t) => {
  const none = await open(t, { path: "/#today", settings: { block: [] } });
  assert.match(none.text("#now"), /No daily block yet/);
  assert.equal(none.text("#checklist h2"), "Today");
  assert.equal(none.text("#nav-block"), "");
  await none.b.ask("/api/settings", { block: [{ habit: "Read", minutes: 20 }], block_days: [6] });
  await none.pass(15000);
  assert.match(none.text("#now"), /No block today/);
  assert.match(none.text("#checklist h2"), /not on today/);
});

test("a timer: counting down, pausing, Focus mode and finishing", async (t) => {
  const p = await open(t, { path: "/#today" });
  p.s.at("10:30");
  await p.pass(15000);
  await p.click("Start 20 min", "#now");
  assert.ok(p.shown("#focus"));
  assert.equal(p.document.activeElement.textContent, "Pause");
  assert.deepEqual([p.text("#focus-habit"), p.text("#focus-of"), p.text("#focus-next")], ["Read", "of 20 minutes", "Next: Walk, 30 minutes."]);
  p.s.at("10:35");
  await p.pass(1000);
  assert.deepEqual([p.text("#focus-clock"), p.document.title], ["15:00", "15:00 · Read"]);
  assert.equal(p.$(".js-bar").style.width, "25%");

  await p.click("Pause", "#focus");
  p.s.at("10:50");
  await p.pass(1000);
  assert.deepEqual([p.text("#focus-clock"), p.document.title, p.text("#focus-label")], ["15:00", "Paused · 15:00 · Read", "Paused"]);
  p.event(p.document, "keydown", { key: "Escape" });
  assert.ok(!p.shown("#focus"));
  await p.pass(15000);
  assert.ok(!p.shown("#focus"), "it stays closed for this timer");
  await p.click("Resume", "#now");
  await p.click("Pause", "#now");
  await p.click("Resume", "#chip");
  p.$(".chip-open").click();
  assert.ok(p.shown("#focus"));

  const notes = [];
  p.window.AudioContext = class {
    currentTime = 0;
    createOscillator() { const o = { frequency: {}, connect: (x) => x, start: () => notes.push(o.frequency.value), stop() {} }; return o; }
    createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (x) => x }; }
  };
  p.s.at("11:05");
  await p.pass(1000);
  await p.pass(1000);
  assert.deepEqual([p.text("#focus-clock"), notes], ["0:00", [660, 880]], "it chimes once");
  await p.pass(6000);
  assert.ok(!p.shown("#focus") && !p.shown("#chip"));
  await p.pass(1000);
  assert.equal(p.document.title, "Askesis");
  assert.deepEqual((await p.state()).days["2026-11-30"].done, ["Read"]);
});

test("stopping a timer doesn't tick the habit, and a browser without sound is fine", async (t) => {
  const p = await open(t);
  await p.click("Start Sing timer");
  assert.equal(p.text("#focus-next"), "When the timer ends, it's checked off.");
  assert.equal(p.all("#focus-steps li").length, 0);
  p.s.at("09:30");
  await p.pass(1000);
  await p.b.ask("/api/toggle", { habit: "Sing" }); // it finished, so this unticks it
  await p.click("Start Walk timer");
  await p.click("Stop", "#chip");
  const state = await p.state();
  assert.deepEqual([state.timer, state.days["2026-11-30"].done], [null, []]);
});

test("the block editor: order, minutes, adding and removing, then saving", async (t) => {
  const p = await open(t, { path: "/#block" });
  assert.deepEqual(block(p), ["Read 10:30 to 10:50", "Walk 10:50 to 11:20"]);
  await p.click("Move Walk earlier");
  assert.deepEqual(block(p), ["Walk 10:30 to 11:00", "Read 11:00 to 11:20"]);
  assert.equal(p.document.activeElement.getAttribute("aria-label"), "Walk minutes", "at the top, focus moves to its minutes");
  await p.click("Move Walk later");
  await p.click("Remove Walk from the block");
  p.$("#add-habit").value = "Sing";
  p.$("#add-minutes").value = "999";
  await p.click("Add to block");
  const minutes = p.$('[aria-label="Read minutes"]');
  minutes.value = "45";
  p.event(minutes, "input");
  p.$("#settings-form").block_start.value = "23:30";
  p.event(p.$("#settings-form").block_start, "input");
  assert.deepEqual(block(p), ["Read 23:30 to 00:15", "Sing 00:15 to 00:45"]);
  assert.equal(p.text("#block-end"), "The block ends at 00:45.");
  p.all("input[name=day]")[6].checked = false;
  await p.fill("#settings-form", { reminders: 1, sound: false, timezone: "Europe/Athens" });
  assert.ok(p.shown("#saved"));
  await p.pass(2000);
  assert.ok(!p.shown("#saved"));
  const { settings } = await p.state();
  assert.deepEqual(settings.block, [{ habit: "Read", minutes: 45 }, { habit: "Sing", minutes: 30 }]);
  assert.deepEqual([settings.block_start, settings.reminders, settings.block_days, settings.timezone], ["23:30", 1, [0, 1, 2, 3, 4, 5], "Europe/Athens"]);
  await p.click("Remove Read from the block");
  await p.click("Remove Sing from the block");
  assert.equal(p.text("#block-end"), "No habits in the block, so no nudges.");
});

test("edits made after saving aren't wiped by the page refreshing itself", async (t) => {
  const p = await open(t, { path: "/#block" });
  p.button("Save").focus();
  await p.fill("#settings-form", { reminders: 1 });
  await p.click("Remove Walk from the block");
  p.document.activeElement.blur();
  await p.pass(15000);
  assert.deepEqual(block(p), ["Read 10:30 to 10:50"]);
});

test("your habits: adding, renaming, moving and removing", async (t) => {
  const p = await open(t, { path: "/#habits" });
  await p.fill("#add-habit-form", { name: "Draw" });
  assert.deepEqual([habits(p), p.$("#add-habit-form").elements.name.value], [["Read", "Walk", "Sing", "Draw"], ""]);
  await p.fill("#add-habit-form", { name: "draw" });
  assert.match(p.text("#error"), /already/);
  assert.equal(p.$("#add-habit-form").elements.name.value, "draw", "what you typed is kept");
  await p.click("Move Draw up");
  assert.deepEqual(habits(p), ["Read", "Walk", "Draw", "Sing"]);
  assert.ok(!p.shown("#error"));
  await p.click("Move Draw down");
  assert.equal(p.document.activeElement.closest("li").dataset.habit, "Draw");

  const input = p.$('[aria-label="Rename Walk"]');
  input.focus();
  input.value = "Hike";
  await p.pass(15000);
  assert.equal(input.isConnected, true, "a refresh doesn't interrupt typing");
  input.addEventListener("blur", () => p.event(input, "change"));
  p.event(input, "keydown", { key: "Enter" });
  await p.settle();
  assert.deepEqual(habits(p), ["Read", "Hike", "Sing", "Draw"]);
  assert.match(block(p)[1], /^Hike/, "the block follows");

  p.answer = false;
  await p.click("Remove Hike");
  assert.equal(habits(p).length, 4);
  p.answer = true;
  await p.click("Remove Hike");
  assert.deepEqual(habits(p), ["Read", "Sing", "Draw"]);
  assert.match(p.asked[0], /past check marks are kept/);
});

test("notifications: turning them on, testing them and turning them off", async (t) => {
  const push = await subscription();
  const p = await open(t, { path: "/#notifications", push });
  assert.equal(p.registered, "/sw.js");
  assert.match(p.text("#push-status"), /even when the tab is closed/);
  assert.match(p.text("#device-list"), /No devices get notifications yet/);
  await p.click("Turn on notifications");
  assert.equal(p.text("#push-status"), "Notifications are on for this device.");
  assert.equal(Buffer.from(p.key).toString("base64url"), p.s.env.VAPID_PUBLIC_KEY);
  assert.match(p.text("#device-list"), /^Windows PC, Chrome \(this device\)Notifications since/);
  await p.click("Send a test notification");
  assert.equal((await push.read(p.s.sent.at(-1).body)).title, "Askesis test");
  assert.ok(p.shown("#test-sent"));
  await p.pass(3000);
  assert.ok(!p.shown("#test-sent"));
  await p.click("Turn off on this device");
  assert.deepEqual([p.subscribed, p.s.rows("SELECT * FROM push_subscriptions").length], [false, 0]);
});

test("notifications: when they can't be turned on, the page says why", async (t) => {
  const push = await subscription();
  const s = site(t);
  const b = await s.person("maya");
  const status = async (options) => (await open(t, { s, b, path: "/#notifications", ...options })).text("#push-status");
  assert.match(await status({}), /This browser can't receive notifications/);
  assert.match(await status({ agent: "iphone" }), /Add to Home Screen/);
  assert.match(await status({ push, agent: "iphone", installed: true }), /on this phone/);
  assert.match(await status({ push, permission: "denied" }), /are blocked/);

  const p = await open(t, { s, b, push });
  p.answer = false;
  await p.click("Turn on notifications");
  assert.match(p.text("#push-status"), /are blocked/);
  const broken = await open(t, { s, b, push });
  broken.window.fetch = async () => { throw new TypeError("offline"); };
  await broken.click("Turn on notifications");
  assert.match(broken.text("#error"), /Couldn't turn on notifications: offline/);
  s.env.VAPID_PUBLIC_KEY = undefined;
  const unready = await open(t, { s, b, push });
  await unready.click("Turn on notifications");
  assert.match(unready.text("#error"), /aren't set up on the server/);
});

test("devices are named, and the tip to install fits the computer", async (t) => {
  const push = await subscription();
  const s = site(t);
  const b = await s.person("maya");
  const cases = [
    ["edge", {}, "Windows PC, Edge", ""], ["safari", {}, "Mac, Safari", "in Safari's menu bar"], ["macChrome", {}, "Mac, Chrome", "open askesisapp.org in Safari"],
    ["linux", {}, "Computer, Chrome", "open Chrome's menu"], ["firefox", {}, "Computer, Firefox", ""], ["android", {}, "Android phone, Chrome", ""],
    ["iphone", { installed: true }, "iPhone (home screen app)", ""], ["safari", { installed: true }, "Mac (home screen app)", ""],
    ["safari", { platform: "MacIntel", touch: 5, installed: true }, "iPad (home screen app)", ""],
  ];
  for (const [agent, options, label, tip] of cases) {
    const p = await open(t, { s, b, push, agent, path: "/#notifications", ...options });
    if (tip) assert.ok(p.text("#install-tip").includes(tip), label); else assert.ok(!p.shown("#install-tip"), label);
    await p.click("Turn on notifications");
    assert.equal(s.rows("SELECT label FROM push_subscriptions").at(-1).label, label);
    p.window.close();
  }
});

test("Windows PCs: the key is shown once, and a PC can be removed", async (t) => {
  const p = await open(t, { path: "/#notifications" });
  await p.fill("#add-device-form", { name: "Desk PC" });
  const key = p.text("#new-key .key");
  assert.match(key, /^ask_/);
  await p.click("Copy key");
  assert.deepEqual(p.copied, [key]);
  assert.match(p.text("#device-list"), /Desk PC \(Windows app\)Not connected yet/);
  await p.click("Done", "#new-key");
  assert.ok(!p.document.body.innerHTML.includes(key));
  assert.equal((await p.b.fetch("/api/device/notifications", { headers: { Authorization: `Bearer ${key}` } })).status, 200);
  const later = await open(t, { s: p.s, b: p.b });
  assert.match(later.text("#device-list"), /Last checked in/);
  later.answer = false;
  await later.click("Remove", "#device-list");
  assert.equal(later.all("#device-list button").length, 1);
  later.answer = true;
  await later.click("Remove", "#device-list");
  assert.match(later.text("#device-list"), /No devices/);
});

test("a device from the old address says what to do", async (t) => {
  const p = await open(t, { before: async (b, s) => {
    await s.env.DB.prepare("INSERT INTO push_subscriptions (email, endpoint, p256dh, auth, label, created) VALUES ('maya', 'https://old/1', 'x', 'x', NULL, '2026-11-01')").run();
  } });
  assert.match(p.text("#device-list"), /^BrowserSet up at the old address/);
  await p.click("Remove", "#device-list");
  assert.match(p.text("#device-list"), /No devices/);
});

test("your account: a new password and a new recovery code", async (t) => {
  const p = await open(t, { path: "/#account" });
  await p.fill("#password-form", { current: PASSWORD, password: NEW, again: "different" });
  assert.match(p.text("#error"), /don't match/);
  await p.fill("#password-form", { current: "wrong", password: NEW, again: NEW });
  assert.match(p.text("#error"), /isn't right/);
  await p.fill("#password-form", { current: PASSWORD, password: NEW, again: NEW });
  assert.deepEqual([p.shown("#password-saved"), p.shown("#error")], [true, false]);
  await p.pass(6000);
  assert.ok(!p.shown("#password-saved"));
  await p.fill("#recovery-form", { password: NEW });
  const code = p.text("#new-recovery .key");
  await p.click("Copy code");
  assert.deepEqual(p.copied, [code]);
  await p.click("Done", "#new-recovery");
  assert.ok(!p.shown("#new-recovery"));
  await p.s.browser().ask("/api/recover", { username: "maya", code, password: PASSWORD });
});

test("deleting your account asks first", async (t) => {
  const p = await open(t, { path: "/#account" });
  p.answer = false;
  await p.fill("#delete-form", { password: PASSWORD });
  await p.state();
  p.answer = true;
  await p.fill("#delete-form", { password: PASSWORD });
  assert.deepEqual([p.went, p.s.rows("SELECT * FROM users WHERE username = 'maya'")], [["/"], []]);
});

test("signing out, and being signed out", async (t) => {
  const p = await open(t);
  await p.click("Sign out");
  assert.deepEqual(p.went, ["/login"]);
  await p.pass(15000);
  assert.deepEqual(p.went, ["/login", "/login"]);
});

test("the admin adds, re-links and removes people", async (t) => {
  const s = site(t);
  const admin = await s.admin();
  await s.person("maya");
  await s.env.DB.prepare("INSERT INTO users (email, created) VALUES ('old@example.com', 'x')").run();
  const p = await open(t, { s, b: admin, path: "/#people" });
  assert.equal(p.text("#view-title"), "People");
  const row = (name) => p.all("#people-list li").find((li) => li.querySelector("strong").textContent === name);
  assert.match(row("eric").textContent, /Admin\. /);
  assert.match(row("old@example.com").textContent, /Needs a username/);
  assert.ok(![...row("eric").querySelectorAll("button")].some((b) => b.textContent === "Remove"));
  await p.fill("#invite-form", { username: "lee" });
  const first = p.text("#new-link .key");
  assert.ok(first.startsWith(`${ORIGIN}/login#`));
  await p.click("Copy link");
  assert.deepEqual(p.copied, [first]);
  assert.match(row("lee").textContent, /Hasn't used their setup link/);
  for (const name of ["lee", "maya"]) {
    row(name).querySelector("button").click();
    await p.settle();
    assert.match(p.text("#new-link"), new RegExp(`Setup link for ${name}`));
  }
  assert.match(p.asked[0], /The old one stops working/);
  assert.match(p.asked[1], /Their current password stops working/);
  await p.click("Done", "#new-link");
  [...row("maya").querySelectorAll("button")].at(-1).click();
  await p.settle();
  assert.equal(row("maya"), undefined);
  assert.match(p.asked[2], /all their tracker data are deleted/);
});

test("the local Windows version has no accounts, so those pages stay hidden", async (t) => {
  const s = site(t);
  const b = await s.person("maya");
  const p = await openPage(t, "index", b, { fetch: async (path, options) => {
    if (path === "/api/account") return new Response("not found", { status: 404 });
    const state = await (await b.fetch(path, options)).json();
    delete state.me;
    delete state.settings.timezone;
    return Response.json(state);
  } });
  for (const id of ["#nav-notify-item", "#nav-account-item", "#nav-people-item", "#account-line", "#timezone-field"]) assert.equal(p.$(id).hidden, true, id);
  assert.ok(p.$("#grid tbody tr"));
});

test("coming back to the tab refreshes it, and a server problem shows at the top", async (t) => {
  const p = await open(t);
  await p.b.ask("/api/habits/add", { name: "Draw" });
  p.event(p.document, "visibilitychange");
  await p.settle();
  assert.equal(p.text("#nav-habits"), "4");
  p.window.fetch = async () => new Response("oops", { status: 500 });
  await p.pass(15000);
  assert.match(p.text("#error"), /Something went wrong \(500\)/);
});

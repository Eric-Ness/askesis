import assert from "node:assert/strict";
import { test } from "node:test";
import { openPage } from "../testing/page.js";
import { PASSWORD, site } from "../testing/site.js";

const NEW = "another few words";

// Cloudflare's robot check, as the page sees it.
function robot(p, token = "ok") {
  const calls = [];
  p.window.turnstile = { render: (at, options) => { calls.push(options.sitekey); return 7; }, getResponse: () => token, reset: (id) => calls.push(`reset ${id}`) };
  p.window.onTurnstileLoad();
  return calls;
}

test("signing in", async (t) => {
  const s = site(t);
  await s.person("maya");
  const p = await openPage(t, "login", s.browser(), { path: "/login" });
  await p.fill("#login", { username: "maya", password: "wrong" });
  assert.match(p.text("#problem"), /isn't right/);
  assert.equal(p.$("#send").disabled, false);
  await p.fill("#login", { username: "maya", password: PASSWORD });
  assert.deepEqual([p.went, p.shown("#problem")], [["/"], false]);
});

test("a dead connection and a broken answer are explained", async (t) => {
  const s = site(t);
  const p = await openPage(t, "login", s.browser(), { path: "/login" });
  p.failing = true;
  await p.fill("#login", { username: "maya", password: PASSWORD });
  assert.match(p.text("#problem"), /Can't reach Askesis/);
  const broken = await openPage(t, "login", null, { path: "/login", fetch: async () => new Response("oops", { status: 500 }) });
  await broken.fill("#login", { username: "maya", password: PASSWORD });
  assert.match(broken.text("#problem"), /Something went wrong/);
});

test("signing up shows the recovery code, and the way on opens once it's saved", async (t) => {
  const s = site(t);
  const b = s.browser();
  const p = await openPage(t, "login", b, { path: "/signup" });
  assert.equal(p.text("#title"), "Create your account");
  assert.match(p.$("head script").src, /^https:\/\/challenges\.cloudflare\.com\//);
  const calls = robot(p);
  assert.ok(p.shown("#robot"));
  await p.fill("#login", { username: "maya", password: PASSWORD, again: "different" });
  assert.match(p.text("#problem"), /don't match/);
  await p.fill("#login", { username: "admin", password: PASSWORD, again: PASSWORD });
  assert.match(p.text("#problem"), /taken/);
  assert.deepEqual(calls, ["site-key", "reset 7"]);
  await p.fill("#login", { username: "maya", password: PASSWORD, again: PASSWORD });
  assert.equal(p.text("#title"), "Welcome to Askesis");

  await p.click("Copy");
  assert.deepEqual(p.copied, [p.text(".recovery")]);
  await s.browser().ask("/api/recover", { username: "maya", code: p.copied[0], password: NEW });
  const go = p.$("a.button"), tick = p.$("input[type=checkbox]");
  const follow = () => go.dispatchEvent(new p.window.Event("click", { cancelable: true }));
  assert.deepEqual([go.getAttribute("aria-disabled"), follow()], ["true", false]);
  tick.checked = true;
  p.event(tick, "change");
  assert.deepEqual([go.getAttribute("aria-disabled"), follow()], ["false", true]);
});

test("signing up before the robot check has loaded says to finish it", async (t) => {
  const p = await openPage(t, "login", site(t).browser(), { path: "/signup" });
  await p.fill("#login", { username: "maya", password: PASSWORD, again: PASSWORD });
  assert.match(p.text("#problem"), /not a robot/);
});

test("sign-up says when it's closed", async (t) => {
  const p = await openPage(t, "login", site(t, { TURNSTILE_SECRET: undefined }).browser(), { path: "/signup" });
  assert.match(p.text("#problem"), /isn't open yet/);
  assert.equal(p.$("#send").disabled, true);
});

test("a forgotten password", async (t) => {
  const s = site(t);
  const { recovery } = await s.browser().signUp("maya");
  const p = await openPage(t, "login", s.browser(), { path: "/forgot" });
  await p.fill("#login", { username: "maya", code: "nope", password: NEW, again: NEW });
  assert.match(p.text("#problem"), /don't match/);
  await p.fill("#login", { username: "maya", code: recovery, password: NEW, again: NEW });
  assert.equal(p.text("#title"), "Your new password is set");
  assert.notEqual(p.text(".recovery"), recovery);
});

test("a setup link lets someone choose a password, and leaves the address bar", async (t) => {
  const s = site(t);
  const { link } = await (await s.admin()).ask("/api/admin/add", { username: "lee" });
  const b = s.browser();
  const p = await openPage(t, "login", b, { path: link.slice(link.indexOf("/login")) });
  assert.equal(p.text("#title"), "Choose your password");
  assert.ok(!p.shown("#who"));
  await p.fill("#login", { password: PASSWORD, again: PASSWORD });
  assert.match(p.text("#login"), /You're all set.*Your username is lee/);
  assert.equal((await b.ask("/api/state")).me.username, "lee");
  await p.go("another");
  assert.deepEqual(p.went, ["reload"]);
});

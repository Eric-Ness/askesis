// web/sw.js: what a browser does with a notification, even with no Askesis tab open.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compileFunction } from "node:vm";

const FILE = new URL("../../web/sw.js", import.meta.url);
const ORIGIN = "https://askesisapp.org";

function worker(windows = []) {
  const on = {}, done = { shown: [], opened: [], fetched: [], claimed: 0, skipped: 0 };
  const self = {
    addEventListener: (type, run) => { on[type] = run; },
    skipWaiting: () => { done.skipped++; },
    location: { origin: ORIGIN },
    registration: { showNotification: async (title, options) => { done.shown.push({ title, ...options }); } },
    clients: { claim: async () => { done.claimed++; }, matchAll: async () => windows, openWindow: async (url) => { done.opened.push(url); } },
  };
  const fetch = async (url, options) => { done.fetched.push({ url, ...options }); throw new TypeError("offline"); };
  compileFunction(readFileSync(FILE, "utf8"), ["self", "fetch"], { filename: FILE.href })(self, fetch);
  return { done, async fire(type, event = {}) { let wait; on[type]({ waitUntil: (p) => { wait = p; }, ...event }); await wait; } };
}
const click = (action, data) => { const note = { data, closed: false, close() { this.closed = true; } }; return { action, notification: note }; };
const NUDGE = { title: "Time for Read", body: "Just 20 minutes.", tag: "askesis-Read", url: `${ORIGIN}/`, start: `${ORIGIN}/start?habit=Read`, skip: `${ORIGIN}/skip?habit=Read`, actions: [{ action: "start", title: "Start" }] };

test("a new version takes over straight away", async () => {
  const w = worker();
  await w.fire("install");
  await w.fire("activate");
  assert.deepEqual([w.done.skipped, w.done.claimed], [1, 1]);
});

test("a nudge is shown with its buttons; something unreadable still shows", async () => {
  const w = worker();
  await w.fire("push", { data: { json: () => NUDGE } });
  await w.fire("push", { data: { json: () => { throw new SyntaxError(); }, text: () => "hello" } });
  await w.fire("push", { data: null });
  const [nudge, plain, empty] = w.done.shown;
  assert.deepEqual([nudge.title, nudge.body, nudge.tag, nudge.renotify, nudge.actions], ["Time for Read", "Just 20 minutes.", "askesis-Read", true, NUDGE.actions]);
  assert.deepEqual([plain.title, plain.body, plain.renotify], ["Askesis", "hello", false]);
  assert.equal(empty.title, "Askesis");
});

test("Skip opens nothing", async () => {
  const w = worker();
  const event = click("skip", NUDGE);
  await w.fire("notificationclick", event);
  assert.deepEqual([w.done.fetched[0].url, w.done.fetched[0].credentials, w.done.opened, event.notification.closed], [NUDGE.skip, "include", [], true]);
});

test("Start and a plain click use the open tab, or a new one", async () => {
  const went = [];
  const tab = (url, steers = true) => ({ url, focus: async () => went.push("focus"), navigate: async (to) => { if (!steers) throw new Error(); went.push(to); } });
  await worker([tab("https://other.example/"), tab(`${ORIGIN}/`)]).fire("notificationclick", click("start", NUDGE));
  assert.deepEqual(went, ["focus", NUDGE.start]);
  for (const windows of [[], [tab(`${ORIGIN}/`, false)]]) {
    const w = worker(windows);
    await w.fire("notificationclick", click("", NUDGE));
    assert.deepEqual(w.done.opened, [NUDGE.url]);
  }
  const w = worker();
  await w.fire("notificationclick", click("", null));
  assert.deepEqual(w.done.opened, ["/"]);
});

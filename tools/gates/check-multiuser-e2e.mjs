// Gate G5: run the Worker locally with a fresh database and act as three
// people: Eric (admin), Bob (invited) and a stranger. Checks invites, admin-only
// actions, per-person data, habit editing, device keys and per-person nudges.
//
// Uses `wrangler dev` with DEV_SKIP_ACCESS=1 from cloud/.dev.vars, so the
// signed-in email comes from an X-Dev-Email header instead of Cloudflare Access.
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

assert.match(readFileSync(join(cloud, ".dev.vars"), "utf8"), /DEV_SKIP_ACCESS=1/, "cloud/.dev.vars must turn on DEV_SKIP_ACCESS");

const migrate = spawnSync("npx", ["wrangler", "d1", "migrations", "apply", "askesis", "--local", "--persist-to", persist],
  { cwd: cloud, shell, encoding: "utf8", input: "y\n" });
assert.equal(migrate.status, 0, `migrations failed:\n${migrate.stdout}\n${migrate.stderr}`);

const dev = spawn("npx", ["wrangler", "dev", "--port", String(PORT), "--persist-to", persist, "--test-scheduled"],
  { cwd: cloud, shell, stdio: "ignore" });
const stop = () => {
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(dev.pid), "/T", "/F"], { stdio: "ignore" });
  else dev.kill("SIGTERM");
};

async function call(email, path, body, headers = {}) {
  const res = await fetch(BASE + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...(email ? { "X-Dev-Email": email } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text };
}

const ERIC = "admin@example.com";
const BOB = "bob@example.com";
const STRANGER = "stranger@example.com";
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

  // Strangers get nothing.
  assert.equal((await call(STRANGER, "/api/state")).status, 403);
  const page = await call(STRANGER, "/");
  assert.equal(page.status, 403);
  assert.match(page.text, /You need an invite/);
  assert.match(page.text, /stranger@example\.com/);
  // Email in the page is escaped.
  assert.doesNotMatch((await call("<b>x</b>@example.com", "/")).text, /<b>x<\/b>/);

  // Eric is the admin.
  let eric = await call(ERIC, "/api/state");
  assert.equal(eric.status, 200);
  assert.equal(eric.json.me.admin, true);

  // Bob can't get in until invited; the invite ignores case.
  assert.equal((await call(BOB, "/api/state")).status, 403);
  const invited = await call(ERIC, "/api/admin/invite", { email: "  Bob@Example.COM " });
  assert.equal(invited.status, 200);
  assert.ok(invited.json.users.some((u) => u.email === BOB && !u.joined), "Bob is listed as invited");
  assert.equal((await call(ERIC, "/api/admin/invite", { email: "not an email" })).status, 400);

  let bob = await call(BOB, "/api/state");
  assert.equal(bob.status, 200, "Bob gets in after the invite");
  assert.equal(bob.json.me.admin, false);
  assert.deepEqual(bob.json.habits, ["Read", "Exercise", "Meditate", "Journal", "Walk"], "Bob starts with the starter habits");
  assert.deepEqual(bob.json.settings.block, [], "Bob's block starts empty");
  assert.ok((await call(ERIC, "/api/admin/users")).json.users.find((u) => u.email === BOB).joined, "Bob shows as joined");

  // Only the admin can manage people.
  assert.equal((await call(BOB, "/api/admin/invite", { email: "friend@example.com" })).status, 403);
  assert.equal((await call(BOB, "/api/admin/users")).status, 403);
  assert.equal((await call(BOB, "/api/admin/remove", { email: ERIC })).status, 403);
  assert.equal((await call(ERIC, "/api/admin/remove", { email: ERIC })).status, 400, "the admin can't remove themselves");

  // Bob edits his own habits.
  assert.equal((await call(BOB, "/api/habits/add", { name: "Practice piano" })).status, 200);
  assert.equal((await call(BOB, "/api/habits/add", { name: "practice PIANO" })).status, 400, "duplicate names are refused");
  assert.match((await call(BOB, "/api/habits/add", { name: "" })).json.error, /needs a name/);
  await call(BOB, "/api/toggle", { habit: "Read" });
  bob = await call(BOB, "/api/habits/rename", { habit: "Read", name: "Reading" });
  assert.ok(today(bob.json).done.includes("Reading"), "renaming keeps today's check mark");
  bob = await call(BOB, "/api/habits/remove", { habit: "Walk" });
  bob = await call(BOB, "/api/habits/move", { habit: "Practice piano", step: -1 });
  assert.deepEqual(bob.json.habits, ["Reading", "Exercise", "Meditate", "Practice piano", "Journal"]);
  await call(BOB, "/api/toggle", { habit: "Practice piano" });

  // Bob can't use habits he doesn't have, even in his block.
  assert.equal((await call(BOB, "/api/toggle", { habit: "PhD" })).status, 400);
  assert.equal((await call(BOB, "/api/timer/start", { habit: "PhD" })).status, 400);
  bob = await call(BOB, "/api/settings", { block: [{ habit: "Practice piano", minutes: 15 }, { habit: "PhD", minutes: 30 }] });
  assert.deepEqual(bob.json.settings.block, [{ habit: "Practice piano", minutes: 15 }]);

  // Eric's data is untouched by Bob's.
  eric = await call(ERIC, "/api/state");
  assert.ok(!eric.json.habits.includes("Practice piano"));
  assert.ok(!today(eric.json).done.includes("Practice piano") && !today(eric.json).done.includes("Reading"));

  // Device keys: each one reaches only its owner's notifications.
  const noKey = await call(null, "/api/device/notifications");
  assert.equal(noKey.status, 401);
  assert.equal((await call(null, "/api/device/notifications", undefined, { Authorization: "Bearer ask_wrong" })).status, 401);
  const bobDevice = await call(BOB, "/api/devices/add", { name: "Bob's PC" });
  const ericDevice = await call(ERIC, "/api/devices/add", { name: "Eric's PC" });
  assert.match(bobDevice.json.key, /^ask_[A-Za-z0-9_-]{43}$/);
  const poll = async (key) => call(null, "/api/device/notifications", undefined, { Authorization: `Bearer ${key}` });
  assert.equal((await poll(bobDevice.json.key)).json.email, BOB);
  assert.deepEqual((await poll(bobDevice.json.key)).json.events, []);

  await call(BOB, "/api/notify/test", {});
  assert.deepEqual((await poll(bobDevice.json.key)).json.events, [{ kind: "test" }], "Bob's PC gets Bob's test");
  assert.deepEqual((await poll(bobDevice.json.key)).json.events, [], "each notification is collected once");
  assert.deepEqual((await poll(ericDevice.json.key)).json.events, [], "Eric's PC doesn't get Bob's test");

  // The minute-by-minute check nudges Bob, and only Bob.
  await call(BOB, "/api/settings", { block_start: "00:00", nudge_until: "23:59", block_days: [0, 1, 2, 3, 4, 5, 6],
    block: [{ habit: "Practice piano", minutes: 15 }, { habit: "Journal", minutes: 5 }] });
  // Piano is already checked off today, so the nudge should be for Journal.
  assert.equal((await fetch(`${BASE}/__scheduled`)).status, 200);
  const nudges = (await poll(bobDevice.json.key)).json.events;
  assert.deepEqual(nudges, [{ kind: "nudge", habit: "Journal", reminder: 0 }], "Bob is nudged for his next block habit");
  assert.deepEqual((await poll(ericDevice.json.key)).json.events, [], "Eric isn't nudged for Bob's block");

  // Web push subscriptions belong to whoever turned them on.
  const sub = { endpoint: "https://push.example.invalid/bob-1", keys: { p256dh: "BPk", auth: "x" }, label: "Bob's phone" };
  assert.equal((await call(BOB, "/api/push/subscribe", sub)).json.account.push.length, 1);
  assert.equal((await call(ERIC, "/api/account")).json.push.length, 0);
  assert.equal((await call(BOB, "/api/push/subscribe", { endpoint: "http://insecure.example/x", keys: sub.keys })).status, 400);

  // Removing a device key locks it out.
  await call(BOB, "/api/devices/remove", { id: bobDevice.json.account.devices[0].id });
  assert.equal((await poll(bobDevice.json.key)).status, 401);
  // Bob can't remove Eric's device.
  await call(BOB, "/api/devices/remove", { id: ericDevice.json.account.devices[0].id });
  assert.equal((await poll(ericDevice.json.key)).status, 200);

  // Removing Bob removes his account and data.
  await call(BOB, "/api/devices/add", { name: "Second PC" });
  const removed = await call(ERIC, "/api/admin/remove", { email: BOB });
  assert.ok(!removed.json.users.some((u) => u.email === BOB));
  assert.equal((await call(BOB, "/api/state")).status, 403);
  await call(ERIC, "/api/admin/invite", { email: BOB });
  bob = await call(BOB, "/api/state");
  assert.ok(!bob.json.habits.includes("Practice piano"), "a re-invited person starts fresh");
  assert.equal((await call(BOB, "/api/account")).json.devices.length, 0, "their old devices are gone");

  console.log("multi-user e2e verified");
} finally {
  stop();
  setTimeout(() => rmSync(persist, { recursive: true, force: true }), 1500);
}

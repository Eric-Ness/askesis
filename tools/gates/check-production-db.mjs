// Gate G6: read the live D1 database and compare Eric's account with the
// snapshot taken just before the migration (.unlazy/pre-migration-state.json).
// The every-minute check keeps changing today's nudges, so this compares what
// must not change: habits, block, settings and every past check mark.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const cloud = fileURLToPath(new URL("../../cloud/", import.meta.url));
// The admin's account key, the same value as the ADMIN_EMAILS secret. Kept out of the repo.
const ADMIN = process.env.ASKESIS_ADMIN_KEY;
assert.ok(ADMIN, "set ASKESIS_ADMIN_KEY to the admin's account key");
const snapshot = JSON.parse(readFileSync(new URL("../../.unlazy/pre-migration-state.json", import.meta.url), "utf8"));

function query(sql) {
  const run = spawnSync("npx", ["wrangler", "d1", "execute", "askesis", "--remote", "--json", "--command", JSON.stringify(sql)],
    { cwd: cloud, shell: process.platform === "win32", encoding: "utf8" });
  assert.equal(run.status, 0, `query failed: ${run.stderr}`);
  return JSON.parse(run.stdout)[0].results;
}

const tables = query("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name);
for (const table of ["users", "user_state", "devices", "push_subscriptions", "outbox"]) assert.ok(tables.includes(table), `table ${table} exists`);
assert.ok(!tables.includes("state"), "the old single-person table is gone");

const users = query(`SELECT email, joined FROM users WHERE email = '${ADMIN.replace(/'/g, "''")}'`);
assert.equal(users.length, 1, "Eric has an account");
assert.ok(users[0].joined, "Eric's account is active");

const rows = query(`SELECT data FROM user_state WHERE email = '${ADMIN.replace(/'/g, "''")}'`);
assert.equal(rows.length, 1, "Eric has tracker data");
const now = JSON.parse(rows[0].data);
assert.deepEqual(now.habits, snapshot.habits, "habits unchanged");
assert.deepEqual(now.settings.block, snapshot.settings.block, "block unchanged");
for (const key of ["block_start", "block_days", "nudge_until", "reminders", "reminder_minutes", "default_minutes", "sound", "timezone"]) {
  assert.deepEqual(now.settings[key], snapshot.settings[key], `setting ${key} unchanged`);
}
let marks = 0;
for (const [day, record] of Object.entries(snapshot.days)) {
  for (const habit of record.done ?? []) {
    assert.ok(now.days[day]?.done?.includes(habit), `${habit} still checked on ${day}`);
    marks++;
  }
}
assert.ok(marks > 0, "the snapshot had check marks to compare");
console.log(`production data verified (${marks} check marks kept)`);

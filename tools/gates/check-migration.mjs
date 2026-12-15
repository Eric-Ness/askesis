// Gate G4: apply the real migration files to a scratch SQLite database holding
// single-person data shaped like production, and check it all ends up in Eric's account,
// and stays there when usernames and passwords arrive.
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";

const dir = new URL("../../cloud/migrations/", import.meta.url);
const sql = (name) => readFileSync(new URL(name, dir), "utf8");

const db = new DatabaseSync(":memory:");
db.exec("PRAGMA foreign_keys = ON");
db.exec(sql("0001_init.sql"));

const before = {
  habits: ["Work", "PhD", "Read"],
  settings: { block_start: "10:30", block: [{ habit: "PhD", minutes: 10 }] },
  days: { "2026-11-30": { done: ["Journal", "Read"], skipped: [], nudges: {} } },
  timer: { habit: "Read", date: "2026-12-01", started: "2026-12-01T20:00:00", ends: "2026-12-01T20:30:00", minutes: 30, paused: "2026-12-01T20:10:00" },
};
db.prepare("INSERT INTO state (id, data, version) VALUES (1, ?, 7)").run(JSON.stringify(before));
db.prepare("INSERT INTO outbox (created, event) VALUES (?, ?)").run("2026-12-01T15:00:00Z", '{"kind":"nudge"}');

db.exec(sql("0002_accounts.sql"));

const users = db.prepare("SELECT email, joined FROM users").all();
assert.equal(users.length, 1, "exactly one user after migration");
assert.equal(users[0].email, "admin@example.com");
assert.ok(users[0].joined, "Eric counts as joined");

const row = db.prepare("SELECT data, version FROM user_state WHERE email = 'admin@example.com'").get();
assert.ok(row, "Eric has a state row");
assert.equal(row.version, 7, "version carried over");
assert.deepEqual(JSON.parse(row.data), before, "data carried over unchanged");

assert.equal(db.prepare("SELECT email FROM outbox").get().email, "admin@example.com", "old outbox rows belong to Eric");
assert.throws(() => db.prepare("SELECT * FROM state").all(), /no such table/, "old table removed");

// The schema must still accept a second person and their device.
db.prepare("INSERT INTO users (email, invited_by, created) VALUES ('kid@example.com', 'admin@example.com', 'now')").run();
db.prepare("INSERT INTO devices (email, name, token_hash, created) VALUES ('kid@example.com', 'PC', 'abc', 'now')").run();
assert.throws(() => db.prepare("INSERT INTO devices (email, name, token_hash, created) VALUES ('nobody@example.com', 'PC', 'def', 'now')").run(),
  /FOREIGN KEY/, "devices must belong to a user");

db.exec(sql("0003_login.sql"));
db.prepare("UPDATE users SET username = 'eric' WHERE email = 'admin@example.com'").run();
assert.deepEqual(JSON.parse(db.prepare("SELECT data FROM user_state WHERE email = 'admin@example.com'").get().data), before, "data kept through 0003");
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM devices WHERE email = 'kid@example.com'").get().n, 1, "devices kept through 0003");
assert.throws(() => db.prepare("UPDATE users SET username = 'eric' WHERE email = 'kid@example.com'").run(), /UNIQUE/, "usernames are unique");
db.prepare("INSERT INTO sessions (token_hash, email, expires) VALUES ('t', 'kid@example.com', 1)").run();
db.prepare("DELETE FROM users WHERE email = 'kid@example.com'").run();
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sessions").get().n, 0, "removing a person removes their sessions");

console.log("migration verified");

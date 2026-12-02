// Same cases as tests/test_core.py, so the two versions stay in step.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as core from "../src/core.js";

const at = (hhmm, day = "2026-11-30") => core.parseLocal(`${day}T${hhmm}:00`); // 2026-11-30 is a Monday
const plus = (when, minutes) => new Date(when.getTime() + minutes * 60000);

// Most tests use Eric's habits and block, the same fixture as the Python tests.
const ERIC_HABITS = ["Work", "PhD", "Read", "Exercise", "Meditate", "Journal", "Create music",
  "No money", "Academic reading", "10,000 steps", "Walk"];
const ERIC_BLOCK = [
  { habit: "Work", minutes: 30 },
  { habit: "Academic reading", minutes: 30 },
  { habit: "PhD", minutes: 30 },
];
function ericData() {
  const data = core.newData("America/New_York");
  data.habits = [...ERIC_HABITS];
  data.settings.block = structuredClone(ERIC_BLOCK);
  return data;
}
const ERIC_SETTINGS = { ...core.DEFAULT_SETTINGS, block: ERIC_BLOCK };

test("no nudge before the block", () => {
  assert.deepEqual(core.tick(ericData(), at("10:29")), []);
});

test("first nudge at block start, then quiet until a reminder is due", () => {
  const data = ericData();
  assert.deepEqual(core.tick(data, at("10:30")), [{ kind: "nudge", habit: "Work", reminder: 0 }]);
  assert.deepEqual(core.tick(data, at("10:40")), []);
});

test("two reminders, then quiet", () => {
  const data = ericData();
  core.tick(data, at("10:30"));
  assert.equal(core.tick(data, at("10:45"))[0].reminder, 1);
  assert.equal(core.tick(data, at("11:00"))[0].reminder, 2);
  assert.deepEqual(core.tick(data, at("11:15")), []);
  assert.deepEqual(core.tick(data, at("13:00")), []);
});

test("a finished timer checks off and offers the next habit", () => {
  const data = ericData();
  core.tick(data, at("10:30"));
  core.startTimer(data, "Work", at("10:32"));
  assert.deepEqual(core.tick(data, at("10:50")), []);
  assert.deepEqual(core.tick(data, at("11:02")), [{ kind: "finished", habit: "Work", next: "Academic reading" }]);
  assert.ok(data.days["2026-11-30"].done.includes("Work"));
  assert.deepEqual(core.tick(data, at("11:10")), []);
  assert.deepEqual(core.tick(data, at("11:17")), [{ kind: "nudge", habit: "Academic reading", reminder: 1 }]);
});

test("the whole block", () => {
  const data = ericData();
  let now = at("10:30");
  let events;
  for (const habit of ["Work", "Academic reading", "PhD"]) {
    core.startTimer(data, habit, now);
    now = plus(now, 30);
    events = core.tick(data, now);
    assert.equal(events[0].habit, habit);
  }
  assert.equal(events[0].next, null);
  assert.deepEqual(core.tick(data, plus(now, 60)), []);
});

test("skip moves to the next habit", () => {
  const data = ericData();
  core.tick(data, at("10:30"));
  core.skip(data, "Work", at("10:31"));
  assert.deepEqual(core.tick(data, at("10:31")), [{ kind: "nudge", habit: "Academic reading", reminder: 0 }]);
});

test("a habit checked by hand is not nudged", () => {
  const data = ericData();
  core.toggle(data, "2026-11-30", "Work");
  assert.equal(core.tick(data, at("10:30"))[0].habit, "Academic reading");
});

test("days setting", () => {
  const data = ericData();
  data.settings.block_days = [0, 1, 2, 3, 4];
  assert.deepEqual(core.tick(data, at("10:30", "2026-12-05")), []);
  assert.equal(core.tick(data, at("10:30")).length, 1);
});

test("no nudges after the cutoff", () => {
  assert.deepEqual(core.tick(ericData(), at("17:30")), []);
});

test("a timer outside the block still checks off", () => {
  const data = ericData();
  core.startTimer(data, "Read", at("20:00"));
  assert.deepEqual(core.tick(data, at("20:30")), [{ kind: "finished", habit: "Read", next: null }]);
  assert.ok(data.days["2026-11-30"].done.includes("Read"));
});

test("pause keeps the time left", () => {
  const data = ericData();
  core.startTimer(data, "Read", at("20:00"));
  core.pauseTimer(data, at("20:10"));
  // Paused well past the original end: it neither finishes nor nudges.
  assert.deepEqual(core.tick(data, at("20:45")), []);
  core.resumeTimer(data, at("20:45"));
  assert.equal(data.timer.ends, "2026-11-30T21:05:00");
  assert.deepEqual(core.tick(data, at("21:04")), []);
  assert.equal(core.tick(data, at("21:05"))[0].habit, "Read");
});

test("pausing twice and resuming twice is harmless", () => {
  const data = ericData();
  core.startTimer(data, "Read", at("20:00"));
  core.pauseTimer(data, at("20:10"));
  core.pauseTimer(data, at("20:20"));
  core.resumeTimer(data, at("20:30"));
  core.resumeTimer(data, at("20:40"));
  assert.equal(data.timer.ends, "2026-11-30T20:50:00");
});

test("a paused timer clears at midnight", () => {
  const data = ericData();
  core.startTimer(data, "Read", at("22:00"));
  core.pauseTimer(data, at("22:10"));
  core.tick(data, at("23:59"));
  assert.ok(data.timer);
  assert.deepEqual(core.tick(data, at("00:00", "2026-12-01")), []);
  assert.equal(data.timer, null);
  assert.ok(!data.days["2026-11-30"].done.includes("Read"));
});

test("a running timer is not cleared at midnight", () => {
  const data = ericData();
  core.startTimer(data, "Read", at("23:50"));
  assert.equal(core.tick(data, at("00:20", "2026-12-01"))[0].kind, "finished");
});

test("no nudges while paused", () => {
  const data = ericData();
  core.startTimer(data, "Work", at("10:25"));
  core.pauseTimer(data, at("10:28"));
  assert.deepEqual(core.tick(data, at("10:30")), []);
});

test("nudges follow a rearranged block with its own lengths", () => {
  const data = ericData();
  data.settings = core.cleanSettings(data.settings, {
    block: [{ habit: "PhD", minutes: 10 }, { habit: "Read", minutes: 20 }, { habit: "Work", minutes: 45 }],
  }, data.habits);
  assert.equal(core.tick(data, at("10:30"))[0].habit, "PhD");
  assert.equal(core.startTimer(data, "PhD", at("10:31")).minutes, 10);
  assert.equal(core.tick(data, at("10:41"))[0].next, "Read");
  assert.equal(core.startTimer(data, "Read", at("10:42")).minutes, 20);
});

test("duplicate habits in the block are dropped", () => {
  const cleaned = core.cleanSettings(ERIC_SETTINGS, {
    block: [{ habit: "Read", minutes: 10 }, { habit: "Read", minutes: 40 }, { habit: "PhD", minutes: 25 }],
  }, ERIC_HABITS);
  assert.deepEqual(cleaned.block, [{ habit: "Read", minutes: 10 }, { habit: "PhD", minutes: 25 }]);
});

test("sound setting", () => {
  assert.equal(core.DEFAULT_SETTINGS.sound, true);
  assert.equal(core.cleanSettings(core.DEFAULT_SETTINGS, { sound: false }, ERIC_HABITS).sound, false);
  assert.equal(core.cleanSettings(core.DEFAULT_SETTINGS, { sound: "no" }, ERIC_HABITS).sound, true);
});

test("an empty block is allowed and sends no nudges", () => {
  const data = ericData();
  data.settings = core.cleanSettings(data.settings, { block: [] }, data.habits);
  assert.deepEqual(core.tick(data, at("10:30")), []);
});

test("bad settings are ignored", () => {
  const cleaned = core.cleanSettings(ERIC_SETTINGS, {
    block_start: "25:00", nudge_until: "18:15", block_days: [0, 9, "x", 6], reminders: 99,
    block: [{ habit: "PhD", minutes: 45 }, { habit: "Nope", minutes: 5 }], timezone: "Not/AZone",
  }, ERIC_HABITS);
  assert.equal(cleaned.block_start, "10:30");
  assert.equal(cleaned.nudge_until, "18:15");
  assert.deepEqual(cleaned.block_days, [0, 6]);
  assert.equal(cleaned.reminders, 2);
  assert.deepEqual(cleaned.block, [{ habit: "PhD", minutes: 45 }]);
  assert.equal(cleaned.timezone, "America/New_York");
});

test("localNow gives wall-clock time in the chosen zone", () => {
  const instant = new Date("2026-11-30T15:30:00Z");
  assert.equal(core.iso(core.localNow("America/New_York", instant)), "2026-11-30T10:30:00");
  assert.equal(core.iso(core.localNow("Europe/London", instant)), "2026-11-30T15:30:00");
});

test("a new account starts with starter habits, an empty block and its own time zone", () => {
  const data = core.newData("Europe/London");
  assert.deepEqual(data.habits, core.STARTER_HABITS);
  assert.deepEqual(data.settings.block, []);
  assert.equal(data.settings.timezone, "Europe/London");
  assert.equal(core.newData("Not/AZone").settings.timezone, "America/New_York");
  assert.deepEqual(core.tick(data, at("10:30")), [], "no block means no nudges");
});

test("habits can be added, with names checked", () => {
  const data = core.newData();
  assert.equal(core.addHabit(data, "  Practice   piano "), "Practice piano");
  assert.ok(data.habits.includes("Practice piano"));
  assert.throws(() => core.addHabit(data, "practice PIANO"), core.HabitError);
  assert.throws(() => core.addHabit(data, "   "), core.HabitError);
  assert.throws(() => core.addHabit(data, "x".repeat(core.MAX_HABIT_NAME + 1)), core.HabitError);
  while (data.habits.length < core.MAX_HABITS) core.addHabit(data, `Habit ${data.habits.length}`);
  assert.throws(() => core.addHabit(data, "One too many"), core.HabitError);
});

test("renaming a habit carries its block slot, timer and history with it", () => {
  const data = ericData();
  core.toggle(data, "2026-11-29", "PhD");
  core.tick(data, at("10:30"));
  core.skip(data, "Work", at("10:31"));
  core.tick(data, at("10:31"));
  core.startTimer(data, "Academic reading", at("10:32"));
  core.renameHabit(data, "Academic reading", "Journal articles");
  core.renameHabit(data, "PhD", "Thesis");
  assert.ok(data.habits.includes("Journal articles") && !data.habits.includes("Academic reading"));
  assert.deepEqual(data.settings.block.map((b) => b.habit), ["Work", "Journal articles", "Thesis"]);
  assert.equal(data.timer.habit, "Journal articles");
  assert.ok(data.days["2026-11-29"].done.includes("Thesis"));
  assert.ok(data.days["2026-11-30"].nudges["Journal articles"]);
  assert.ok(!data.days["2026-11-30"].nudges["Academic reading"]);
  assert.throws(() => core.renameHabit(data, "Thesis", "work"), core.HabitError);
  assert.equal(core.renameHabit(data, "Thesis", "thesis"), "thesis", "changing only the case is allowed");
});

test("removing a habit takes it out of the block and stops its timer but keeps history", () => {
  const data = ericData();
  core.toggle(data, "2026-11-29", "PhD");
  core.startTimer(data, "PhD", at("10:00"));
  core.removeHabit(data, "PhD");
  assert.ok(!data.habits.includes("PhD"));
  assert.deepEqual(data.settings.block.map((b) => b.habit), ["Work", "Academic reading"]);
  assert.equal(data.timer, null);
  assert.ok(data.days["2026-11-29"].done.includes("PhD"));
  assert.throws(() => core.removeHabit(data, "PhD"), core.HabitError);
});

test("habits can be reordered", () => {
  const data = core.newData();
  core.moveHabit(data, "Walk", -1);
  assert.deepEqual(data.habits.slice(-2), ["Walk", "Journal"]);
  core.moveHabit(data, "Read", -1);
  assert.equal(data.habits[0], "Read", "moving past the top does nothing");
});

test("the block only accepts the person's own habits", () => {
  const cleaned = core.cleanSettings(core.DEFAULT_SETTINGS, {
    block: [{ habit: "Practice piano", minutes: 15 }, { habit: "Read", minutes: 20 }],
  }, ["Read", "Practice piano"]);
  assert.deepEqual(cleaned.block.map((b) => b.habit), ["Practice piano", "Read"]);
  const other = core.cleanSettings(core.DEFAULT_SETTINGS, { block: [{ habit: "Practice piano", minutes: 15 }] }, ["Read"]);
  assert.deepEqual(other.block, []);
});

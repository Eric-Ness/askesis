// Habit tracking, timers and nudges. A port of askesis/core.py.
//
// Times are "wall clock" times in the user's time zone, held in Date objects
// whose UTC fields carry the local date and time. Always use the getUTC*
// methods on them. localNow() makes one from a real instant.

export const HABITS = [
  "Work",
  "PhD",
  "Read",
  "Exercise",
  "Meditate",
  "Journal",
  "Create music",
  "No money",
  "Academic reading",
  "10,000 steps",
  "Walk",
];

export const DEFAULT_SETTINGS = {
  // The focus block: when it starts, which days (0 = Monday) and what's in it.
  block_start: "10:30",
  block_days: [0, 1, 2, 3, 4, 5, 6],
  block: [
    { habit: "Work", minutes: 30 },
    { habit: "Academic reading", minutes: 30 },
    { habit: "PhD", minutes: 30 },
  ],
  // No nudges after this time, so a late start to the day doesn't mean a pile of alerts.
  nudge_until: "17:00",
  // After the first nudge, remind this many more times, this many minutes apart.
  reminders: 2,
  reminder_minutes: 15,
  // Timer length for habits outside the block.
  default_minutes: 30,
  // Play the tray app's loud chime with each notification, instead of Windows' quiet one.
  sound: true,
  timezone: "America/New_York",
};

export function newData() {
  return { habits: [...HABITS], settings: structuredClone(DEFAULT_SETTINGS), days: {}, timer: null };
}

export function localNow(timeZone, instant = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(instant).map((p) => [p.type, p.value]),
  );
  return new Date(Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second));
}

export const iso = (when) => when.toISOString().slice(0, 19);
export const dayKey = (when) => when.toISOString().slice(0, 10);
export const parseLocal = (text) => new Date(`${text}Z`);
export const weekday = (when) => (when.getUTCDay() + 6) % 7;
const addMinutes = (when, minutes) => new Date(when.getTime() + minutes * 60000);

export function atTime(now, hhmm) {
  const [hour, minute] = hhmm.split(":").map(Number);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, minute));
}

export function dayState(data, key) {
  const day = (data.days[key] ??= {});
  day.done ??= [];
  day.skipped ??= [];
  day.nudges ??= {};
  return day;
}

export function toggle(data, key, habit) {
  const day = dayState(data, key);
  if (day.done.includes(habit)) {
    day.done = day.done.filter((h) => h !== habit);
    return false;
  }
  day.done.push(habit);
  day.skipped = day.skipped.filter((h) => h !== habit);
  return true;
}

export function skip(data, habit, now) {
  const day = dayState(data, dayKey(now));
  if (!day.skipped.includes(habit)) day.skipped.push(habit);
}

export function minutesFor(settings, habit) {
  const item = settings.block.find((b) => b.habit === habit);
  return item ? item.minutes : settings.default_minutes;
}

export function startTimer(data, habit, now, minutes) {
  minutes ||= minutesFor(data.settings, habit);
  data.timer = {
    habit,
    date: dayKey(now),
    started: iso(now),
    ends: iso(addMinutes(now, minutes)),
    minutes,
  };
  return data.timer;
}

export function stopTimer(data) {
  data.timer = null;
}

// Freeze the running timer. `paused` records when, so resuming can add the time back.
export function pauseTimer(data, now) {
  if (data.timer && !data.timer.paused) data.timer.paused = iso(now);
  return data.timer;
}

// Carry on a paused timer, moving its end later by however long it was paused.
export function resumeTimer(data, now) {
  const { timer } = data;
  if (timer?.paused) {
    const away = now.getTime() - parseLocal(timer.paused).getTime();
    timer.ends = iso(new Date(parseLocal(timer.ends).getTime() + away));
    timer.paused = null;
  }
  return timer;
}

export function nextInBlock(data, now) {
  const { settings } = data;
  if (!settings.block_days.includes(weekday(now))) return null;
  const day = dayState(data, dayKey(now));
  const item = settings.block.find((b) => !day.done.includes(b.habit) && !day.skipped.includes(b.habit));
  return item ? item.habit : null;
}

export function inNudgeWindow(settings, now) {
  return settings.block_days.includes(weekday(now))
    && atTime(now, settings.block_start) <= now && now < atTime(now, settings.nudge_until);
}

// Finish a timer that has run out and send any nudge that is due. Changes
// `data` in place and returns events for the notifier:
//   { kind: "finished", habit, next }   { kind: "nudge", habit, reminder }
export function tick(data, now) {
  const { settings } = data;
  const today = dayState(data, dayKey(now));

  // A timer left paused clears at midnight, without checking the habit off.
  if (data.timer?.paused && data.timer.paused.slice(0, 10) < dayKey(now)) data.timer = null;
  const { timer } = data;

  if (timer) {
    // A paused timer never finishes, and nobody is nudged while a habit is under way.
    if (timer.paused || now < parseLocal(timer.ends)) return [];
    const { habit } = timer;
    const { done } = dayState(data, timer.date);
    if (!done.includes(habit)) done.push(habit);
    data.timer = null;
    const upcoming = inNudgeWindow(settings, now) ? nextInBlock(data, now) : null;
    if (upcoming) {
      // The "finished" notification offers the next habit, so it counts as its first nudge.
      today.nudges[upcoming] = { count: 1, last: iso(now) };
    }
    return [{ kind: "finished", habit, next: upcoming }];
  }

  if (!inNudgeWindow(settings, now)) return [];
  const habit = nextInBlock(data, now);
  if (!habit) return [];

  const sent = today.nudges[habit];
  if (!sent) {
    today.nudges[habit] = { count: 1, last: iso(now) };
    return [{ kind: "nudge", habit, reminder: 0 }];
  }
  const reminderDue = addMinutes(parseLocal(sent.last), settings.reminder_minutes);
  if (sent.count <= settings.reminders && now >= reminderDue) {
    sent.count += 1;
    sent.last = iso(now);
    return [{ kind: "nudge", habit, reminder: sent.count - 1 }];
  }
  return [];
}

const isInt = (value, low, high) => Number.isInteger(value) && value >= low && value <= high;

// Merge settings sent from the page, keeping only valid values.
export function cleanSettings(current, incoming) {
  const settings = structuredClone(current);
  for (const key of ["block_start", "nudge_until"]) {
    const match = /^(\d{1,2}):(\d{2})$/.exec(incoming[key] ?? "");
    if (match && +match[1] < 24 && +match[2] < 60) {
      settings[key] = `${match[1].padStart(2, "0")}:${match[2]}`;
    }
  }
  if (Array.isArray(incoming.block_days)) {
    settings.block_days = [...new Set(incoming.block_days.filter((d) => isInt(d, 0, 6)))].sort();
  }
  for (const [key, low, high] of [["reminders", 0, 5], ["reminder_minutes", 1, 120], ["default_minutes", 1, 180]]) {
    if (isInt(incoming[key], low, high)) settings[key] = incoming[key];
  }
  if (typeof incoming.sound === "boolean") settings.sound = incoming.sound;
  if (Array.isArray(incoming.block)) {
    settings.block = incoming.block
      .filter((item) => item && HABITS.includes(item.habit) && isInt(item.minutes, 1, 180))
      // Each habit can appear once; nudges and timers look habits up by name.
      .filter((item, i, all) => all.findIndex((other) => other?.habit === item.habit) === i)
      .map(({ habit, minutes }) => ({ habit, minutes }));
  }
  if (typeof incoming.timezone === "string") {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: incoming.timezone });
      settings.timezone = incoming.timezone;
    } catch {
      // Unknown time zone: keep the old one.
    }
  }
  return settings;
}

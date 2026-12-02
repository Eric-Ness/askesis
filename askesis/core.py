"""Habit tracking, timers and nudges.

Everything here works on a plain dict (the saved data) and takes `now` as an
argument, so it can be tested without a clock, a server or notifications.
"""
import copy
from datetime import datetime, timedelta

MAX_HABITS = 30
MAX_HABIT_NAME = 40

# The habit list a new local tracker starts with. After that, data["habits"] is the list.
HABITS = [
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
]

DEFAULT_SETTINGS = {
    # The focus block: when it starts, which days (0 = Monday) and what's in it.
    "block_start": "10:30",
    "block_days": [0, 1, 2, 3, 4, 5, 6],
    "block": [
        {"habit": "Work", "minutes": 30},
        {"habit": "Academic reading", "minutes": 30},
        {"habit": "PhD", "minutes": 30},
    ],
    # No nudges after this time, so a late start to the day doesn't mean a pile of alerts.
    "nudge_until": "17:00",
    # After the first nudge, remind this many more times, this many minutes apart.
    "reminders": 2,
    "reminder_minutes": 15,
    # Timer length for habits outside the block.
    "default_minutes": 30,
    # Play the tray app's loud chime with each notification, instead of Windows' quiet one.
    "sound": True,
}


def new_data():
    return {"habits": list(HABITS), "settings": copy.deepcopy(DEFAULT_SETTINGS), "days": {}, "timer": None}


class HabitError(ValueError):
    pass


def clean_habit_name(data, name, except_name=None):
    """Trims a habit name and checks it can be used. `except_name` is the habit being renamed."""
    clean = " ".join(name.split()) if isinstance(name, str) else ""
    if not clean:
        raise HabitError("A habit needs a name.")
    if len(clean) > MAX_HABIT_NAME:
        raise HabitError(f"Keep habit names to {MAX_HABIT_NAME} characters.")
    if any(h != except_name and h.lower() == clean.lower() for h in data["habits"]):
        raise HabitError(f'There\'s already a habit called "{clean}".')
    return clean


def add_habit(data, name):
    if len(data["habits"]) >= MAX_HABITS:
        raise HabitError(f"You can have up to {MAX_HABITS} habits.")
    clean = clean_habit_name(data, name)
    data["habits"].append(clean)
    return clean


def rename_habit(data, old, new):
    """Renames a habit everywhere it appears: the list, the block, the timer and the history."""
    if old not in data["habits"]:
        raise HabitError(f'No habit called "{old}".')
    clean = clean_habit_name(data, new, old)
    if clean == old:
        return clean
    swap = lambda h: clean if h == old else h  # noqa: E731
    data["habits"] = [swap(h) for h in data["habits"]]
    for item in data["settings"]["block"]:
        item["habit"] = swap(item["habit"])
    if data.get("timer") and data["timer"]["habit"] == old:
        data["timer"]["habit"] = clean
    for day in data["days"].values():
        day["done"] = [swap(h) for h in day.get("done", [])]
        day["skipped"] = [swap(h) for h in day.get("skipped", [])]
        if old in day.get("nudges", {}):
            day["nudges"][clean] = day["nudges"].pop(old)
    return clean


def remove_habit(data, name):
    """Removes a habit from the list and the block. Past check marks stay in the history,
    so adding a habit with the same name again brings them back."""
    if name not in data["habits"]:
        raise HabitError(f'No habit called "{name}".')
    data["habits"] = [h for h in data["habits"] if h != name]
    data["settings"]["block"] = [item for item in data["settings"]["block"] if item["habit"] != name]
    if data.get("timer") and data["timer"]["habit"] == name:
        data["timer"] = None


def move_habit(data, name, step):
    habits = data["habits"]
    if name not in habits:
        return
    old = habits.index(name)
    new = old + step
    if 0 <= new < len(habits):
        habits.insert(new, habits.pop(old))


def day_state(data, key):
    """The record for one date (YYYY-MM-DD), created on first use."""
    day = data["days"].setdefault(key, {})
    day.setdefault("done", [])
    day.setdefault("skipped", [])
    day.setdefault("nudges", {})
    return day


def at_time(now, hhmm):
    hour, minute = (int(part) for part in hhmm.split(":"))
    return now.replace(hour=hour, minute=minute, second=0, microsecond=0)


def toggle(data, key, habit):
    """Check or uncheck a habit on a date. Returns the new checked state."""
    day = day_state(data, key)
    if habit in day["done"]:
        day["done"].remove(habit)
        return False
    day["done"].append(habit)
    if habit in day["skipped"]:
        day["skipped"].remove(habit)
    return True


def skip(data, habit, now):
    """Leave a block habit for today, so the nudges move on to the next one."""
    day = day_state(data, now.date().isoformat())
    if habit not in day["skipped"]:
        day["skipped"].append(habit)


def minutes_for(settings, habit):
    for item in settings["block"]:
        if item["habit"] == habit:
            return item["minutes"]
    return settings["default_minutes"]


def start_timer(data, habit, now, minutes=None):
    """Start a timer, replacing any running one."""
    minutes = minutes or minutes_for(data["settings"], habit)
    data["timer"] = {
        "habit": habit,
        "date": now.date().isoformat(),
        "started": now.isoformat(timespec="seconds"),
        "ends": (now + timedelta(minutes=minutes)).isoformat(timespec="seconds"),
        "minutes": minutes,
    }
    return data["timer"]


def stop_timer(data):
    data["timer"] = None


def pause_timer(data, now):
    """Freeze the running timer. `paused` records when, so resuming can add the time back."""
    timer = data.get("timer")
    if timer and not timer.get("paused"):
        timer["paused"] = now.isoformat(timespec="seconds")
    return timer


def resume_timer(data, now):
    """Carry on a paused timer, moving its end later by however long it was paused."""
    timer = data.get("timer")
    if timer and timer.get("paused"):
        away = now - datetime.fromisoformat(timer["paused"])
        timer["ends"] = (datetime.fromisoformat(timer["ends"]) + away).isoformat(timespec="seconds")
        timer["paused"] = None
    return timer


def next_in_block(data, now):
    """The first block habit not yet done or skipped today, or None."""
    settings = data["settings"]
    if now.weekday() not in settings["block_days"]:
        return None
    day = day_state(data, now.date().isoformat())
    for item in settings["block"]:
        if item["habit"] not in day["done"] and item["habit"] not in day["skipped"]:
            return item["habit"]
    return None


def in_nudge_window(settings, now):
    return (
        now.weekday() in settings["block_days"]
        and at_time(now, settings["block_start"]) <= now < at_time(now, settings["nudge_until"])
    )


def tick(data, now):
    """Finish a timer that has run out and send any nudge that is due.

    Changes `data` in place and returns a list of events for the caller to
    show as notifications:
      {"kind": "finished", "habit": ..., "next": habit or None}
      {"kind": "nudge", "habit": ..., "reminder": 0, 1, 2...}
    """
    settings = data["settings"]
    today = day_state(data, now.date().isoformat())
    timer = data.get("timer")

    # A timer left paused clears at midnight, without checking the habit off.
    if timer and timer.get("paused") and datetime.fromisoformat(timer["paused"]).date() < now.date():
        data["timer"] = timer = None

    if timer:
        # A paused timer never finishes, and nobody is nudged while a habit is under way.
        if timer.get("paused") or now < datetime.fromisoformat(timer["ends"]):
            return []
        habit = timer["habit"]
        done = day_state(data, timer["date"])["done"]
        if habit not in done:
            done.append(habit)
        data["timer"] = None
        upcoming = next_in_block(data, now) if in_nudge_window(settings, now) else None
        if upcoming:
            # The "finished" notification offers the next habit, so it counts as its first nudge.
            today["nudges"][upcoming] = {"count": 1, "last": now.isoformat(timespec="seconds")}
        return [{"kind": "finished", "habit": habit, "next": upcoming}]

    if not in_nudge_window(settings, now):
        return []
    habit = next_in_block(data, now)
    if not habit:
        return []

    sent = today["nudges"].get(habit)
    if sent is None:
        today["nudges"][habit] = {"count": 1, "last": now.isoformat(timespec="seconds")}
        return [{"kind": "nudge", "habit": habit, "reminder": 0}]

    reminder_due = datetime.fromisoformat(sent["last"]) + timedelta(minutes=settings["reminder_minutes"])
    if sent["count"] <= settings["reminders"] and now >= reminder_due:
        sent["count"] += 1
        sent["last"] = now.isoformat(timespec="seconds")
        return [{"kind": "nudge", "habit": habit, "reminder": sent["count"] - 1}]
    return []


def clean_settings(current, incoming, habits):
    """Merge settings sent from the page, keeping only valid values."""
    settings = dict(current)
    for key in ("block_start", "nudge_until"):
        value = incoming.get(key)
        if isinstance(value, str):
            try:
                hour, minute = (int(part) for part in value.split(":"))
            except ValueError:
                continue
            if 0 <= hour < 24 and 0 <= minute < 60:
                settings[key] = f"{hour:02d}:{minute:02d}"
    days = incoming.get("block_days")
    if isinstance(days, list):
        settings["block_days"] = sorted({d for d in days if isinstance(d, int) and 0 <= d <= 6})
    for key, low, high in (("reminders", 0, 5), ("reminder_minutes", 1, 120), ("default_minutes", 1, 180)):
        value = incoming.get(key)
        if isinstance(value, int) and low <= value <= high:
            settings[key] = value
    if isinstance(incoming.get("sound"), bool):
        settings["sound"] = incoming["sound"]
    block = incoming.get("block")
    if isinstance(block, list):
        settings["block"] = []
        for item in block:
            valid = (
                isinstance(item, dict)
                and item.get("habit") in habits
                and isinstance(item.get("minutes"), int)
                and 1 <= item["minutes"] <= 180
            )
            # Each habit can appear once; nudges and timers look habits up by name.
            if valid and all(kept["habit"] != item["habit"] for kept in settings["block"]):
                settings["block"].append({"habit": item["habit"], "minutes": item["minutes"]})
    return settings

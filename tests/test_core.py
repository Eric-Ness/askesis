import unittest
from datetime import datetime, timedelta

from askesis import core

MONDAY = datetime(2026, 11, 30)


def at(hhmm, day=MONDAY):
    hour, minute = map(int, hhmm.split(":"))
    return day.replace(hour=hour, minute=minute)


class NudgeTests(unittest.TestCase):
    def setUp(self):
        self.data = core.new_data()

    def test_no_nudge_before_block(self):
        self.assertEqual(core.tick(self.data, at("10:29")), [])

    def test_first_nudge_at_block_start(self):
        events = core.tick(self.data, at("10:30"))
        self.assertEqual(events, [{"kind": "nudge", "habit": "Work", "reminder": 0}])
        # Nothing more until the reminder is due.
        self.assertEqual(core.tick(self.data, at("10:40")), [])

    def test_two_reminders_then_quiet(self):
        core.tick(self.data, at("10:30"))
        self.assertEqual(core.tick(self.data, at("10:45"))[0]["reminder"], 1)
        self.assertEqual(core.tick(self.data, at("11:00"))[0]["reminder"], 2)
        self.assertEqual(core.tick(self.data, at("11:15")), [])
        self.assertEqual(core.tick(self.data, at("13:00")), [])

    def test_timer_finishing_checks_off_and_offers_next(self):
        core.tick(self.data, at("10:30"))
        core.start_timer(self.data, "Work", at("10:32"))
        self.assertEqual(core.tick(self.data, at("10:50")), [])
        events = core.tick(self.data, at("11:02"))
        self.assertEqual(events, [{"kind": "finished", "habit": "Work", "next": "Academic reading"}])
        self.assertIn("Work", self.data["days"]["2026-11-30"]["done"])
        # The finished notification counts as the first nudge, so the next one is a reminder 15 minutes later.
        self.assertEqual(core.tick(self.data, at("11:10")), [])
        self.assertEqual(core.tick(self.data, at("11:17")), [{"kind": "nudge", "habit": "Academic reading", "reminder": 1}])

    def test_whole_block(self):
        now = at("10:30")
        for habit in ("Work", "Academic reading", "PhD"):
            core.start_timer(self.data, habit, now)
            now += timedelta(minutes=30)
            events = core.tick(self.data, now)
            self.assertEqual(events[0]["habit"], habit)
        self.assertIsNone(events[0]["next"])
        self.assertEqual(core.tick(self.data, now + timedelta(hours=1)), [])

    def test_skip_moves_to_next_habit(self):
        core.tick(self.data, at("10:30"))
        core.skip(self.data, "Work", at("10:31"))
        self.assertEqual(core.tick(self.data, at("10:31")), [{"kind": "nudge", "habit": "Academic reading", "reminder": 0}])

    def test_habit_checked_by_hand_is_not_nudged(self):
        core.toggle(self.data, "2026-11-30", "Work")
        self.assertEqual(core.tick(self.data, at("10:30"))[0]["habit"], "Academic reading")

    def test_days_setting(self):
        self.data["settings"]["block_days"] = [0, 1, 2, 3, 4]
        saturday = MONDAY + timedelta(days=5)
        self.assertEqual(core.tick(self.data, at("10:30", saturday)), [])
        self.assertEqual(len(core.tick(self.data, at("10:30"))), 1)

    def test_no_nudges_after_cutoff(self):
        self.assertEqual(core.tick(self.data, at("17:30")), [])

    def test_timer_outside_block_still_checks_off(self):
        core.start_timer(self.data, "Read", at("20:00"))
        events = core.tick(self.data, at("20:30"))
        self.assertEqual(events, [{"kind": "finished", "habit": "Read", "next": None}])
        self.assertIn("Read", self.data["days"]["2026-11-30"]["done"])


class PauseTests(unittest.TestCase):
    def test_pause_keeps_the_time_left(self):
        data = core.new_data()
        core.start_timer(data, "Read", at("20:00"))
        core.pause_timer(data, at("20:10"))
        # Paused well past the original end: it neither finishes nor nudges.
        self.assertEqual(core.tick(data, at("20:45")), [])
        core.resume_timer(data, at("20:45"))
        self.assertEqual(data["timer"]["ends"], "2026-11-30T21:05:00")
        self.assertEqual(core.tick(data, at("21:04")), [])
        self.assertEqual(core.tick(data, at("21:05"))[0]["habit"], "Read")

    def test_pausing_twice_and_resuming_twice_is_harmless(self):
        data = core.new_data()
        core.start_timer(data, "Read", at("20:00"))
        core.pause_timer(data, at("20:10"))
        core.pause_timer(data, at("20:20"))
        core.resume_timer(data, at("20:30"))
        core.resume_timer(data, at("20:40"))
        self.assertEqual(data["timer"]["ends"], "2026-11-30T20:50:00")

    def test_paused_timer_clears_at_midnight(self):
        data = core.new_data()
        core.start_timer(data, "Read", at("22:00"))
        core.pause_timer(data, at("22:10"))
        self.assertIsNotNone(data["timer"])
        core.tick(data, at("23:59"))
        self.assertIsNotNone(data["timer"])
        tuesday = MONDAY + timedelta(days=1)
        self.assertEqual(core.tick(data, at("00:00", tuesday)), [])
        self.assertIsNone(data["timer"])
        self.assertNotIn("Read", data["days"]["2026-11-30"]["done"])

    def test_running_timer_is_not_cleared_at_midnight(self):
        data = core.new_data()
        core.start_timer(data, "Read", at("23:50"))
        events = core.tick(data, at("00:20", MONDAY + timedelta(days=1)))
        self.assertEqual(events[0]["kind"], "finished")

    def test_no_nudges_while_paused(self):
        data = core.new_data()
        core.start_timer(data, "Work", at("10:25"))
        core.pause_timer(data, at("10:28"))
        self.assertEqual(core.tick(data, at("10:30")), [])


class CustomBlockTests(unittest.TestCase):
    def test_nudges_follow_the_new_order_and_lengths(self):
        data = core.new_data()
        data["settings"] = core.clean_settings(data["settings"], {"block": [
            {"habit": "PhD", "minutes": 10},
            {"habit": "Read", "minutes": 20},
            {"habit": "Work", "minutes": 45},
        ]}, data["habits"])
        self.assertEqual(core.tick(data, at("10:30"))[0]["habit"], "PhD")
        self.assertEqual(core.start_timer(data, "PhD", at("10:31"))["minutes"], 10)
        self.assertEqual(core.tick(data, at("10:41"))[0]["next"], "Read")
        self.assertEqual(core.start_timer(data, "Read", at("10:42"))["minutes"], 20)


class SettingsTests(unittest.TestCase):
    def test_duplicate_habits_in_block_are_dropped(self):
        cleaned = core.clean_settings(core.DEFAULT_SETTINGS, {"block": [
            {"habit": "Read", "minutes": 10}, {"habit": "Read", "minutes": 40}, {"habit": "PhD", "minutes": 25},
        ]}, core.HABITS)
        self.assertEqual(cleaned["block"], [{"habit": "Read", "minutes": 10}, {"habit": "PhD", "minutes": 25}])

    def test_sound_setting(self):
        self.assertTrue(core.DEFAULT_SETTINGS["sound"])
        self.assertFalse(core.clean_settings(core.DEFAULT_SETTINGS, {"sound": False}, core.HABITS)["sound"])
        self.assertTrue(core.clean_settings(core.DEFAULT_SETTINGS, {"sound": "no"}, core.HABITS)["sound"])

    def test_empty_block_is_allowed(self):
        data = core.new_data()
        data["settings"] = core.clean_settings(data["settings"], {"block": []}, data["habits"])
        self.assertEqual(core.tick(data, at("10:30")), [])

    def test_bad_values_are_ignored(self):
        current = dict(core.DEFAULT_SETTINGS)
        cleaned = core.clean_settings(current, {
            "block_start": "25:00", "nudge_until": "18:15", "block_days": [0, 9, "x", 6],
            "reminders": 99, "block": [{"habit": "PhD", "minutes": 45}, {"habit": "Nope", "minutes": 5}],
        }, core.HABITS)
        self.assertEqual(cleaned["block_start"], "10:30")
        self.assertEqual(cleaned["nudge_until"], "18:15")
        self.assertEqual(cleaned["block_days"], [0, 6])
        self.assertEqual(cleaned["reminders"], 2)
        self.assertEqual(cleaned["block"], [{"habit": "PhD", "minutes": 45}])


class HabitEditingTests(unittest.TestCase):
    def test_add_checks_names(self):
        data = core.new_data()
        self.assertEqual(core.add_habit(data, "  Practice   piano "), "Practice piano")
        self.assertIn("Practice piano", data["habits"])
        for bad in ("practice PIANO", "   ", "x" * (core.MAX_HABIT_NAME + 1)):
            with self.assertRaises(core.HabitError):
                core.add_habit(data, bad)

    def test_rename_carries_block_timer_and_history(self):
        data = core.new_data()
        core.toggle(data, "2026-11-29", "PhD")
        core.tick(data, at("10:30"))
        core.start_timer(data, "Work", at("10:32"))
        core.rename_habit(data, "Work", "Day job")
        core.rename_habit(data, "PhD", "Thesis")
        self.assertEqual([b["habit"] for b in data["settings"]["block"]], ["Day job", "Academic reading", "Thesis"])
        self.assertEqual(data["timer"]["habit"], "Day job")
        self.assertIn("Thesis", data["days"]["2026-11-29"]["done"])
        self.assertIn("Day job", data["days"]["2026-11-30"]["nudges"])
        self.assertEqual(core.DEFAULT_SETTINGS["block"][0]["habit"], "Work", "defaults are untouched")
        with self.assertRaises(core.HabitError):
            core.rename_habit(data, "Thesis", "read")

    def test_remove_keeps_history(self):
        data = core.new_data()
        core.toggle(data, "2026-11-29", "PhD")
        core.start_timer(data, "PhD", at("10:00"))
        core.remove_habit(data, "PhD")
        self.assertNotIn("PhD", data["habits"])
        self.assertIsNone(data["timer"])
        self.assertNotIn("PhD", [b["habit"] for b in data["settings"]["block"]])
        self.assertIn("PhD", data["days"]["2026-11-29"]["done"])

    def test_move(self):
        data = core.new_data()
        core.move_habit(data, "PhD", -1)
        self.assertEqual(data["habits"][:2], ["PhD", "Work"])
        core.move_habit(data, "PhD", -1)
        self.assertEqual(data["habits"][0], "PhD")

    def test_block_only_takes_own_habits(self):
        cleaned = core.clean_settings(core.DEFAULT_SETTINGS, {"block": [
            {"habit": "Practice piano", "minutes": 15}, {"habit": "Read", "minutes": 20},
        ]}, ["Read"])
        self.assertEqual(cleaned["block"], [{"habit": "Read", "minutes": 20}])


class LimitTests(unittest.TestCase):
    def setUp(self):
        self.data = core.new_data()

    def test_only_so_many_habits(self):
        while len(self.data["habits"]) < core.MAX_HABITS:
            core.add_habit(self.data, f"Habit {len(self.data['habits'])}")
        self.assertRaises(core.HabitError, core.add_habit, self.data, "One too many")

    def test_unknown_habits(self):
        self.assertRaises(core.HabitError, core.rename_habit, self.data, "Nope", "Yes")
        self.assertRaises(core.HabitError, core.remove_habit, self.data, "Nope")
        before = list(self.data["habits"])
        core.move_habit(self.data, "Nope", 1)
        self.assertEqual(core.rename_habit(self.data, "Work", " Work "), "Work")
        self.assertEqual(self.data["habits"], before)

    def test_removing_the_habit_being_timed_stops_the_timer(self):
        core.start_timer(self.data, "Work", at("10:30"))
        core.remove_habit(self.data, "Work")
        self.assertIsNone(self.data["timer"])

    def test_ticking_undoes_a_skip_and_ticking_again_unticks(self):
        core.skip(self.data, "Work", at("10:30"))
        self.assertTrue(core.toggle(self.data, "2026-11-30", "Work"))
        self.assertEqual(core.day_state(self.data, "2026-11-30")["skipped"], [])
        self.assertFalse(core.toggle(self.data, "2026-11-30", "Work"))
        self.assertEqual(core.day_state(self.data, "2026-11-30")["done"], [])

    def test_a_time_that_is_not_a_time(self):
        settings = core.clean_settings(self.data["settings"], {"block_start": "soon", "nudge_until": "9:05"}, self.data["habits"])
        self.assertEqual((settings["block_start"], settings["nudge_until"]), ("10:30", "09:05"))


if __name__ == "__main__":
    unittest.main()

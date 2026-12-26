"""The tray apps, their notifications and connecting to an account.

This PC may be running the real Askesis, so nothing here touches its key, its data folder, the registry,
the speakers, the browser or the tray: each is replaced with a stand-in.
"""
import io
import json
import tempfile
import threading
import tkinter
import unittest
import urllib.error
from datetime import datetime
from pathlib import Path
from unittest import mock

from askesis import app, cloud, connect, connect_window, core, notify, packaged, store

CONFIG = {"url": "https://example.test", "key": "ask_1"}
SETTINGS = core.DEFAULT_SETTINGS
NUDGE = {"kind": "nudge", "habit": "Work", "reminder": 0}


class SafeTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.keys = {}
        self.toast = self.patch(notify, "notify")
        self.sound = self.patch(notify.winsound, "PlaySound")
        self.registry = self.patch(notify, "winreg")
        self.browser = self.patch(app.webbrowser, "open")
        self.patch(cloud, "CONFIG", self.folder / "Askesis" / "cloud.json")
        self.patch(cloud.keyring, "get_password", lambda service, name: self.keys.get(name))
        self.patch(cloud.keyring, "set_password", lambda service, name, value: self.keys.update({name: value}))
        self.patch(cloud.keyring, "delete_password", self.delete_key)
        self.startup = self.patch(packaged, "startup")
        self.printed = self.patch(__import__("sys"), "stdout", io.StringIO())

    def patch(self, owner, name, *value):
        patcher = mock.patch.object(owner, name, *value)
        self.addCleanup(patcher.stop)
        return patcher.start()

    def delete_key(self, service, name):
        if self.keys.pop(name, None) is None:
            raise cloud.keyring.errors.PasswordDeleteError()


class NotificationTests(SafeTest):
    def show(self, event, **settings):
        self.toast.reset_mock()
        notify.show(event, {**SETTINGS, **settings}, "http://here")
        (title, body), options = self.toast.call_args
        return title, body, options

    def test_a_nudge_and_its_reminders(self):
        title, body, options = self.show({"kind": "nudge", "habit": "Academic reading", "reminder": 0})
        self.assertEqual((title, body), ("Time for Academic reading", "Just 30 minutes. Start the timer and it counts."))
        self.assertEqual([(b["content"], b["arguments"]) for b in options["buttons"]],
                         [("Start 30 min", "http://here/start?habit=Academic%20reading"), ("Skip today", "http://here/skip?habit=Academic%20reading")])
        self.assertEqual((options["tag"], options["app_id"]), ("academicreading", "Askesis"))
        again = self.show({"kind": "nudge", "habit": "Academic reading", "reminder": 1})
        self.assertEqual((again[0], again[2]["tag"]), ("Still time for Academic reading", "academicreading"))

    def test_finishing(self):
        title, body, options = self.show({"kind": "finished", "habit": "Work", "next": "PhD"})
        self.assertEqual((title, body, options["buttons"][0]["content"]), ("Work done ✓", "Next up: PhD, 30 minutes.", "Start PhD"))
        self.assertEqual(self.show({"kind": "finished", "habit": "PhD", "next": None})[1], "That's the block finished.")
        self.assertEqual(self.show({"kind": "finished", "habit": "Walk", "next": None})[1], "Checked off for today.")

    def test_the_chime_replaces_windows_own_sound(self):
        for event in (NUDGE, {"kind": "test"}):
            self.sound.reset_mock()
            self.assertEqual(self.show(event)[2]["audio"], {"silent": "true"})
            self.sound.assert_called_once()
            self.assertIsNone(self.show(event, sound=False)[2]["audio"])
            self.sound.assert_called_once()
        self.assertTrue(notify.SOUND.exists())

    def test_a_name_without_letters_still_gets_a_tag(self):
        self.assertEqual(notify._tag("!!!"), "askesis")

    def test_registering_the_name(self):
        notify.register_app_id()
        self.assertEqual([c.args[1] for c in self.registry.SetValueEx.call_args_list], ["DisplayName", "IconUri"])


class CloudTests(SafeTest):
    def test_connecting_and_reading_it_back(self):
        self.assertIsNone(cloud.load_config())
        cloud.save_config("https://example.test/", "ask_1")
        self.assertEqual(cloud.load_config(), CONFIG)
        self.assertNotIn("ask_1", cloud.CONFIG.read_text(encoding="utf-8"))
        self.keys.clear()
        self.assertIsNone(cloud.load_config())

    def test_an_old_style_connection_is_replaced(self):
        cloud.CONFIG.parent.mkdir()
        for keys in ({"old-id": "secret"}, {}):
            cloud.CONFIG.write_text('{"url": "https://x", "client_id": "old-id"}', encoding="utf-8")
            self.assertRaises(cloud.NeedsReconnect, cloud.load_config)
            self.keys.update(keys)
            cloud.save_config("https://example.test", "ask_1")
            self.assertEqual(self.keys, {"device-key": "ask_1"})

    def test_collecting_sends_the_key(self):
        reply = {"events": [NUDGE], "settings": {}}
        with mock.patch.object(cloud.urllib.request, "urlopen", return_value=io.BytesIO(json.dumps(reply).encode())) as urlopen:
            self.assertEqual(cloud.fetch_notifications(CONFIG), reply)
        request = urlopen.call_args.args[0]
        self.assertEqual((request.full_url, request.get_header("Authorization")), ("https://example.test/api/device/notifications", "Bearer ask_1"))

    def test_a_refused_key_is_told_apart_from_other_problems(self):
        for code, kind in ((401, PermissionError), (500, urllib.error.HTTPError)):
            error = urllib.error.HTTPError("https://example.test", code, "", {}, io.BytesIO())
            with mock.patch.object(cloud.urllib.request, "urlopen", side_effect=error):
                self.assertRaises(kind, cloud.fetch_notifications, CONFIG)


class ConnectCommandTests(SafeTest):
    def connect(self, address, key, **fetch):
        with mock.patch("builtins.input", return_value=address), mock.patch.object(connect, "getpass", return_value=key), \
                mock.patch.object(cloud, "fetch_notifications", **fetch):
            connect.main()
        return self.printed.getvalue()

    def test_saves_only_a_key_that_works(self):
        self.assertIn("No key entered", self.connect("", " "))
        self.assertIn("Couldn't connect: offline", self.connect("", "ask_1", side_effect=OSError("offline")))
        self.assertEqual(self.keys, {})
        self.assertIn("Connected as maya", self.connect("", " ask_1 ", return_value={"email": "maya"}))
        self.assertEqual(cloud.load_config(), {"url": "https://askesisapp.org", "key": "ask_1"})


class ConnectWindowTests(SafeTest):
    """The real window, kept off the screen, with its buttons pressed from here."""

    def ask(self, steps, answers, **options):
        class Hidden(tkinter.Tk):
            def __init__(self):
                super().__init__()
                self.withdraw()

            def eval(self, script):  # placing the window would also show it
                return ""

            def lift(self):
                pass

            def mainloop(self):
                steps(self)

        self.patch(connect_window, "try_connect", mock.Mock(side_effect=answers))
        with mock.patch.object(tkinter, "Tk", Hidden):
            return connect_window.ask(**options)

    @staticmethod
    def parts(root):
        inside = root.winfo_children()[0].winfo_children()
        return ([w.cget("text") for w in inside if w.winfo_class() == "TLabel"],
                next(w for w in inside if w.winfo_class() == "TEntry"),
                {w.cget("text"): w for w in inside if w.winfo_class() == "TButton"})

    @staticmethod
    def until(root, done):
        gone = threading.Event()
        timer = threading.Timer(20, gone.set)
        timer.start()
        while not done():
            if gone.is_set():
                raise AssertionError("the window never got there")
            root.update()
        timer.cancel()

    def test_a_wrong_key_can_be_tried_again(self):
        def steps(root):
            labels, entry, buttons = self.parts(root)
            self.assertIn("Old key stopped.", labels)
            buttons["Open askesisapp.org"].invoke()
            entry.insert(0, "bad")
            buttons["Connect"].invoke()
            self.assertTrue(buttons["Connect"].instate(["disabled"]))
            root.event_generate("<Return>")
            self.until(root, lambda: "Not that one." in self.parts(root)[0])
            self.assertFalse(buttons["Connect"].instate(["disabled"]))
            buttons["Connect"].invoke()
            self.until(root, lambda: not tkinter._default_root)

        self.assertEqual(self.ask(steps, [(None, "Not that one."), (CONFIG, None)], message="Old key stopped.", icon=notify.ICON), CONFIG)
        self.browser.assert_called_once_with(connect_window.DEFAULT_URL)
        self.assertEqual(connect_window.try_connect.call_args_list, [mock.call(connect_window.DEFAULT_URL, "bad")] * 2)

    def test_closing_it_gives_nothing(self):
        self.assertIsNone(self.ask(lambda root: root.destroy(), [], icon="no-such-file.png"))

    def test_an_answer_that_makes_no_sense(self):
        config, error = connect_window.try_connect("https://x", "k", fetch=mock.Mock(side_effect=ValueError), save=self.fail)
        self.assertEqual((config, "unexpected" in error), (None, True))


class Once(threading.Event):
    """A stop signal that lets a loop go round `times` times."""

    def __init__(self, times=1):
        super().__init__()
        self.times = times

    def wait(self, timeout=None):
        self.times -= 1
        if self.times <= 0:
            self.set()


class TrayFromSourceTests(SafeTest):
    def setUp(self):
        super().setUp()
        self.icon = self.patch(app.pystray, "Icon")
        self.thread = self.patch(app.threading, "Thread")
        self.running = self.patch(app, "already_running", mock.Mock(return_value=False))
        self.server = self.patch(app, "make_server")
        self.patch(app, "Store")

    def test_one_failed_notification_does_not_stop_the_next(self):
        with mock.patch.object(notify, "show", side_effect=[OSError("busy"), None]) as show:
            app.show_all([NUDGE, NUDGE], SETTINGS, "http://here")
        self.assertEqual(show.call_count, 2)
        self.assertIn("busy", self.printed.getvalue())

    def test_the_local_loop_nudges_and_saves(self):
        data = store.Store(self.folder / "data.json")
        with mock.patch.object(app, "datetime") as clock:
            clock.now.return_value = datetime(2026, 11, 30, 10, 30)
            app.local_loop(data, Once(2))
        self.toast.assert_called_once()
        self.assertEqual(store.Store(data.path).data["days"]["2026-11-30"]["nudges"]["Work"]["count"], 1)

    def test_the_local_loop_saves_a_timer_cleared_at_midnight(self):
        data = store.Store(self.folder / "data.json")
        core.start_timer(data.data, "Walk", datetime(2026, 11, 29, 20))
        core.pause_timer(data.data, datetime(2026, 11, 29, 20, 5))
        with mock.patch.object(app, "datetime") as clock:
            clock.now.return_value = datetime(2026, 11, 30, 0, 1)
            app.local_loop(data, Once())
        self.assertIsNone(store.Store(data.path).data["timer"])
        self.toast.assert_not_called()

    def test_the_account_loop_keeps_going_when_offline(self):
        with mock.patch.object(cloud, "fetch_notifications", side_effect=[OSError("offline"), {"events": [NUDGE], "settings": SETTINGS}]):
            app.cloud_loop(CONFIG, Once(2))
        self.toast.assert_called_once()

    def start(self):
        app.main()
        menu = {item.text: item for item in self.icon.call_args.kwargs["menu"].items} if self.icon.called else {}
        return menu

    def test_connected_it_only_collects(self):
        cloud.save_config(**CONFIG)
        menu = self.start()
        self.assertIs(self.thread.call_args.kwargs["target"], app.cloud_loop)
        self.server.assert_not_called()
        menu["Open Askesis"](None)
        self.browser.assert_called_with(CONFIG["url"])
        tray = mock.Mock()
        menu["Quit"](tray)
        tray.stop.assert_called_once()

    def test_on_its_own_it_runs_the_server(self):
        self.registry.CreateKey.side_effect = OSError("no registry")
        menu = self.start()
        self.assertEqual([c.kwargs["target"] for c in self.thread.call_args_list], [self.server.return_value.serve_forever, app.local_loop])
        menu["Quit"](mock.Mock())
        self.server.return_value.shutdown.assert_called_once()

    def test_a_second_copy_just_opens_the_page(self):
        self.running.return_value = True
        self.assertEqual(self.start(), {})
        self.browser.assert_called_once_with(app.LOCAL_URL)

    def test_an_old_connection_stops_and_says_so(self):
        with mock.patch.object(cloud, "load_config", side_effect=cloud.NeedsReconnect):
            self.assertEqual(self.start(), {})
        self.assertEqual(self.toast.call_args.args[0], "Askesis needs reconnecting")


class OneCopyTests(unittest.TestCase):
    def test_a_second_copy_is_noticed(self):
        for module in (app, packaged):
            with mock.patch.object(module.ctypes, "windll") as windll:
                for code, second in ((0, False), (183, True)):
                    windll.shell32.SHGetFolderPathW.return_value = 1
                    windll.kernel32.GetLastError.return_value = code
                    self.assertEqual(module.already_running(), second)


class PackagedTests(SafeTest):
    def setUp(self):
        super().setUp()
        self.icon = self.patch(packaged.pystray, "Icon")
        self.patch(cloud.keyring, "set_keyring")
        self.running = self.patch(packaged, "already_running", mock.Mock(return_value=False))
        self.frozen = self.patch(packaged, "frozen", mock.Mock(return_value=True))
        self.fetch = self.patch(cloud, "fetch_notifications", mock.Mock(return_value={"events": [NUDGE], "settings": SETTINGS}))
        self.patch(notify, "ICON", notify.ICON)

    def tray(self, act):
        """Runs the tray with `act(menu, icon)` standing in for the person using it."""
        def run(setup):
            menu = {item.text: item for item in self.icon.call_args.kwargs["menu"].items}
            act(menu, self.icon.return_value, setup)
        self.icon.return_value.run.side_effect = run
        return packaged.run_tray(CONFIG)

    def test_quit(self):
        def act(menu, icon, setup):
            menu["Open Askesis"](icon)
            menu["Quit"](icon)
            setup(icon)  # already stopped, so it collects nothing
        self.assertEqual(self.tray(act), "quit")
        self.browser.assert_called_once_with(CONFIG["url"])
        self.fetch.assert_not_called()

    def test_it_collects_until_the_key_stops_working(self):
        self.fetch.side_effect = [self.fetch.return_value, OSError("asleep"), PermissionError()]
        with mock.patch.object(app, "CLOUD_POLL_SECONDS", 0):
            self.assertEqual(self.tray(lambda menu, icon, setup: setup(icon)), "unauthorized")
        self.toast.assert_called_once()
        self.assertIn("asleep", self.printed.getvalue())

    def test_disconnecting_asks_first(self):
        cloud.save_config(**CONFIG)
        with mock.patch.object(packaged.ctypes, "windll") as windll:
            windll.user32.MessageBoxW.return_value = 7
            self.assertEqual(self.tray(lambda menu, icon, setup: menu["Disconnect this PC"](icon)), "quit")
            self.assertEqual(cloud.load_config(), CONFIG)
            windll.user32.MessageBoxW.return_value = packaged.IDYES
            self.assertEqual(self.tray(lambda menu, icon, setup: menu["Disconnect this PC"](icon)), "disconnected")
        self.assertIsNone(cloud.load_config())
        self.startup.disable.assert_called_once()

    def test_start_with_windows_switches(self):
        self.startup.is_enabled.return_value = True
        self.tray(lambda menu, icon, setup: self.assertTrue(menu["Start with Windows"].checked) or menu["Start with Windows"](icon))
        self.startup.disable.assert_called_once()
        self.startup.is_enabled.return_value = False
        self.tray(lambda menu, icon, setup: menu["Start with Windows"](icon))
        self.startup.enable.assert_called_once_with(packaged.exe_path())
        self.frozen.return_value = False
        self.tray(lambda menu, icon, setup: self.assertNotIn("Start with Windows", menu))

    def main(self, reasons, asked=()):
        with mock.patch.object(packaged, "run_tray", side_effect=reasons) as tray, \
                mock.patch.object(connect_window, "ask", side_effect=asked) as ask, \
                mock.patch.object(packaged, "data_dir", return_value=self.folder / "icons"):
            packaged.main()
        return tray, ask

    def test_first_run_connects_then_starts_with_windows(self):
        tray, ask = self.main(["quit"], [CONFIG])
        self.assertIsNone(ask.call_args.args[0])
        tray.assert_called_once_with(CONFIG)
        self.startup.enable.assert_called_once()
        self.assertEqual(self.toast.call_args.args[0], "Askesis is connected")
        self.assertEqual(notify.ICON, self.folder / "icons" / "icon.png")
        self.assertTrue(notify.ICON.exists())

    def test_closing_the_window_ends_it(self):
        self.registry.CreateKey.side_effect = OSError("no registry")
        self.assertEqual(self.main([], [None])[0].call_count, 0)

    def test_a_key_that_stopped_working_asks_for_a_new_one(self):
        cloud.save_config(**CONFIG)
        self.toast.side_effect = OSError("notifications off")
        tray, ask = self.main(["unauthorized", "disconnected"], [CONFIG, None])
        self.assertEqual([c.args[0] for c in ask.call_args_list], [packaged.STOPPED_WORKING, None])
        self.startup.follow.assert_called_once()

    def test_an_old_connection_asks_for_a_key(self):
        with mock.patch.object(cloud, "load_config", side_effect=cloud.NeedsReconnect):
            _, ask = self.main([], [None])
        self.assertEqual(ask.call_args.args[0], packaged.OLD_CONNECTION)

    def test_a_second_copy_just_opens_the_page(self):
        cloud.save_config(**CONFIG)
        self.running.return_value = True
        self.assertEqual(self.main([])[0].call_count, 0)
        self.browser.assert_called_once_with(CONFIG["url"])

    def test_the_icon_copy_can_fail_and_is_not_needed_from_source(self):
        before = notify.ICON
        with mock.patch.object(packaged.shutil, "copyfile", side_effect=OSError), mock.patch.object(packaged, "data_dir", return_value=self.folder):
            packaged.use_lasting_icon()
        self.frozen.return_value = False
        packaged.use_lasting_icon()
        self.assertEqual(notify.ICON, before)


if __name__ == "__main__":
    unittest.main()

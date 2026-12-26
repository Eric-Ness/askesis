"""The version that runs entirely on this PC: the saved data and the local web server."""
import http.client
import json
import os
import socket
import tempfile
import threading
import unittest
from datetime import datetime
from pathlib import Path
from unittest import mock

from askesis import core, store
from askesis.server import make_server


class StoreTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "new" / "data.json"

    def test_starts_fresh_and_keeps_what_is_saved(self):
        first = store.Store(self.path)
        self.assertEqual(first.data, core.new_data())
        core.add_habit(first.data, "Café ✓")
        first.save()
        self.assertEqual(store.Store(self.path).data, first.data)
        self.assertEqual([f.name for f in self.path.parent.iterdir()], ["data.json"])

    def test_older_files_get_new_settings(self):
        self.path.parent.mkdir()
        self.path.write_text('{"habits": ["Read"], "settings": {"reminders": 0}}', encoding="utf-8")
        data = store.Store(self.path).data
        self.assertEqual((data["habits"], data["settings"]["reminders"]), (["Read"], 0))
        self.assertEqual((data["settings"]["sound"], data["days"], data["timer"]), (True, {}, None))

    def test_data_folder(self):
        with mock.patch.dict(os.environ, {"ASKESIS_DATA": r"D:\mine"}):
            self.assertEqual(store.data_dir(), Path(r"D:\mine"))
        with mock.patch.dict(os.environ, {"APPDATA": r"C:\Roaming"}):
            os.environ.pop("ASKESIS_DATA", None)
            self.assertEqual(store.data_dir(), Path(r"C:\Roaming\Askesis"))


class ServerTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.store = store.Store(Path(folder.name) / "data.json")
        with socket.socket() as free:
            free.bind(("127.0.0.1", 0))
            self.port = free.getsockname()[1]
        server = make_server(self.store, self.port)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.today = datetime.now().date().isoformat()

    def ask(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        self.addCleanup(connection.close)
        body = body if body is None or isinstance(body, str) else json.dumps(body)
        connection.request(method, path, body, {"Content-Type": "application/json", **(headers or {})} if method == "POST" else headers or {})
        response = connection.getresponse()
        return response, response.read()

    def post(self, path, body=None, status=200, headers=None):
        response, answer = self.ask("POST", path, body or {}, headers)
        self.assertEqual(response.status, status, answer)
        return json.loads(answer) if response.getheader("Content-Type") == "application/json" else None

    def test_serves_the_page_and_nothing_outside_its_folder(self):
        response, body = self.ask("GET", "/")
        self.assertEqual((response.status, response.getheader("Content-Type")), (200, "text/html"))
        self.assertIn(b"/app.js", body)
        self.assertEqual(self.ask("GET", "/style.css")[0].status, 200)
        for path in ("/nope.js", "/public", "/../README.md", "/../askesis/core.py", "/C:/Windows/win.ini"):
            self.assertEqual(self.ask("GET", path)[0].status, 404, path)

    def test_refuses_other_names_for_this_pc(self):
        for method, path in (("GET", "/api/state"), ("POST", "/api/timer/stop")):
            self.assertEqual(self.ask(method, path, headers={"Host": "evil.example"})[0].status, 403)
        self.assertEqual(self.ask("GET", "/api/state", headers={"Host": f"localhost:{self.port}"})[0].status, 200)

    def test_other_websites_cannot_make_changes(self):
        # A page anywhere can send a plain form or text request to this address without asking first.
        for headers in ({"Origin": "https://evil.example"}, {"Origin": "null"}, {"Content-Type": "text/plain"}):
            self.post("/api/habits/remove", {"habit": "Work"}, 403, headers)
        self.assertIn("Work", self.store.data["habits"])
        self.post("/api/habits/remove", {"habit": "Work"}, headers={"Origin": f"http://127.0.0.1:{self.port}"})
        self.assertNotIn("Work", self.store.data["habits"])

    def test_ticking(self):
        self.assertEqual(self.post("/api/toggle", {"habit": "Walk"})["days"][self.today]["done"], ["Walk"])
        self.assertEqual(self.post("/api/toggle", {"habit": "Walk", "date": "2026-01-02"})["days"]["2026-01-02"]["done"], ["Walk"])
        self.assertEqual(store.Store(self.store.path).data["days"][self.today]["done"], ["Walk"])
        for date in ("2026-13-01", "soon", 5):
            self.post("/api/toggle", {"habit": "Walk", "date": date}, 400)

    def test_timers_and_skipping(self):
        self.assertEqual(self.post("/api/timer/start", {"habit": "Work", "minutes": 5})["timer"]["minutes"], 5)
        self.assertEqual(self.post("/api/timer/start", {"habit": "Work", "minutes": 500})["timer"]["minutes"], 30)
        self.assertTrue(self.post("/api/timer/pause")["timer"]["paused"])
        self.assertFalse(self.post("/api/timer/resume")["timer"]["paused"])
        self.assertIsNone(self.post("/api/timer/stop")["timer"])
        self.assertEqual(self.post("/api/skip", {"habit": "Work"})["days"][self.today]["skipped"], ["Work"])

    def test_habits_and_settings(self):
        self.assertEqual(self.post("/api/habits/add", {"name": "Draw"})["habits"][-1], "Draw")
        self.assertEqual(self.post("/api/habits/move", {"habit": "Draw", "step": -1})["habits"][-2], "Draw")
        self.assertIn("Paint", self.post("/api/habits/rename", {"habit": "Draw", "name": "Paint"})["habits"])
        self.assertIn("already", self.post("/api/habits/add", {"name": "paint"}, 400)["error"])
        self.post("/api/habits/move", {"habit": "Paint", "step": 5}, 400)
        self.post("/api/habits/other", {}, 400)
        self.assertEqual(self.post("/api/settings", {"reminders": 4})["settings"]["reminders"], 4)

    def test_odd_requests(self):
        self.post("/api/nothing", {}, 404)
        self.post("/api/toggle", {"habit": "Unknown"}, 404)
        for body in ("not json", "[1]", "5"):
            self.post("/api/toggle", body, 400)

    def test_notification_buttons(self):
        for path in ("/start?habit=Work", "/skip?habit=Academic%20reading"):
            response, _ = self.ask("GET", path)
            self.assertEqual((response.status, response.getheader("Location")), (303, "/"))
        self.assertEqual(self.store.data["timer"]["habit"], "Work")
        self.assertEqual(self.store.data["days"][self.today]["skipped"], ["Academic reading"])
        self.assertEqual(self.ask("GET", "/start?habit=Unknown")[0].status, 404)


if __name__ == "__main__":
    unittest.main()

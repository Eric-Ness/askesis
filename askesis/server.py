"""Local web server for the Askesis page, bound to 127.0.0.1 only."""
import json
import mimetypes
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from . import core

WEB = Path(__file__).parent.parent / "web"


def make_server(store, port):
    allowed_hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            pass

        def _host_ok(self):
            # Refuse requests whose Host isn't this server, so other web pages can't reach it.
            if self.headers.get("Host") in allowed_hosts:
                return True
            self.send_error(403)
            return False

        def _from_our_page(self):
            # Any website can send a plain request to this address, so changes must come from our own page.
            origin = self.headers.get("Origin")
            return (origin is None or origin.removeprefix("http://") in allowed_hosts) \
                and self.headers.get("Content-Type", "").startswith("application/json")

        def _json(self, payload, status=200):
            body = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _redirect_home(self):
            self.send_response(303)
            self.send_header("Location", "/")
            self.end_headers()

        def _state(self):
            now = datetime.now()
            with store.lock:
                data = store.data
                return {
                    "now": now.isoformat(timespec="seconds"),
                    "habits": data["habits"],
                    "settings": data["settings"],
                    "days": data["days"],
                    "timer": data["timer"],
                    "next": core.next_in_block(data, now),
                }

        def do_GET(self):
            if not self._host_ok():
                return
            url = urlparse(self.path)
            habit = parse_qs(url.query).get("habit", [None])[0]

            # Links from notification buttons.
            if url.path in ("/start", "/skip") and habit in store.data["habits"]:
                with store.lock:
                    if url.path == "/start":
                        core.start_timer(store.data, habit, datetime.now())
                    else:
                        core.skip(store.data, habit, datetime.now())
                    store.save()
                return self._redirect_home()

            if url.path == "/api/state":
                return self._json(self._state())

            name = "index.html" if url.path == "/" else url.path.lstrip("/")
            file = (WEB / name).resolve()
            if WEB.resolve() not in file.parents or not file.is_file():
                return self.send_error(404)
            body = file.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", mimetypes.guess_type(file.name)[0] or "application/octet-stream")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _edit_habits(self, data, action, payload):
            name = payload.get("habit")
            if action == "add":
                core.add_habit(data, payload.get("name"))
            elif action == "rename":
                core.rename_habit(data, name, payload.get("name"))
            elif action == "remove":
                core.remove_habit(data, name)
            elif action == "move" and payload.get("step") in (-1, 1):
                core.move_habit(data, name, payload["step"])
            else:
                raise core.HabitError("Unknown habit change.")

        def do_POST(self):
            if not self._host_ok():
                return
            length = int(self.headers.get("Content-Length") or 0)
            if not self._from_our_page():
                self.rfile.read(min(length, 65536))
                return self._json({"error": "not allowed"}, 403)
            try:
                payload = json.loads(self.rfile.read(length) or b"{}")
            except json.JSONDecodeError:
                return self._json({"error": "bad json"}, 400)
            if not isinstance(payload, dict):
                return self._json({"error": "bad json"}, 400)
            habit = payload.get("habit")
            now = datetime.now()

            with store.lock:
                data = store.data
                if self.path == "/api/toggle" and habit in store.data["habits"]:
                    key = payload.get("date") or now.date().isoformat()
                    try:
                        datetime.strptime(key, "%Y-%m-%d")
                    except (TypeError, ValueError):
                        return self._json({"error": "bad date"}, 400)
                    core.toggle(data, key, habit)
                elif self.path == "/api/timer/start" and habit in store.data["habits"]:
                    minutes = payload.get("minutes")
                    core.start_timer(data, habit, now, minutes if isinstance(minutes, int) and 0 < minutes <= 180 else None)
                elif self.path == "/api/timer/stop":
                    core.stop_timer(data)
                elif self.path == "/api/timer/pause":
                    core.pause_timer(data, now)
                elif self.path == "/api/timer/resume":
                    core.resume_timer(data, now)
                elif self.path == "/api/skip" and habit in store.data["habits"]:
                    core.skip(data, habit, now)
                elif self.path == "/api/settings":
                    data["settings"] = core.clean_settings(data["settings"], payload, data["habits"])
                elif self.path.startswith("/api/habits/"):
                    try:
                        self._edit_habits(data, self.path.removeprefix("/api/habits/"), payload)
                    except core.HabitError as error:
                        return self._json({"error": str(error)}, 400)
                else:
                    return self._json({"error": "not found"}, 404)
                store.save()
            return self._json(self._state())

    return ThreadingHTTPServer(("127.0.0.1", port), Handler)

"""Starts Askesis in the tray.

If this PC is connected to the Cloudflare version (python -m askesis.connect),
the tray app only collects and shows notifications. Otherwise it runs
everything locally: the server, the tracker data and the nudge loop.
"""
import ctypes
import threading
import webbrowser
from datetime import datetime

import pystray
from PIL import Image

from . import cloud, core, notify
from .server import make_server
from .store import Store

PORT = 8730
LOCAL_URL = f"http://127.0.0.1:{PORT}"
TICK_SECONDS = 5
CLOUD_POLL_SECONDS = 20
ERROR_ALREADY_EXISTS = 183


def already_running():
    # A named mutex lives as long as this process, so a second copy can tell.
    ctypes.windll.kernel32.CreateMutexW(None, False, "Local\\Askesis")
    return ctypes.windll.kernel32.GetLastError() == ERROR_ALREADY_EXISTS


def show_all(events, settings, base_url):
    for event in events:
        try:
            notify.show(event, settings, base_url)
        except Exception as error:  # a failed notification shouldn't stop the loop
            print("notification failed:", error)


def local_loop(store, stop):
    while not stop.is_set():
        with store.lock:
            timer_before = store.data["timer"]
            events = core.tick(store.data, datetime.now())
            # tick can also clear a paused timer at midnight without any event, which still needs saving.
            if events or store.data["timer"] is not timer_before:
                store.save()
            settings = dict(store.data["settings"])
        show_all(events, settings, LOCAL_URL)
        stop.wait(TICK_SECONDS)


def cloud_loop(config, stop):
    while not stop.is_set():
        try:
            result = cloud.fetch_notifications(config)
            show_all(result["events"], result["settings"], config["url"])
        except Exception as error:  # offline or asleep: try again next time
            print("couldn't reach Askesis:", error)
        stop.wait(CLOUD_POLL_SECONDS)


def main():
    try:
        notify.register_app_id()
    except OSError as error:
        print("couldn't register notification name:", error)

    try:
        config = cloud.load_config()
    except cloud.NeedsReconnect:
        # Running locally instead would quietly split this person's data in two, so stop and say so.
        notify.notify("Askesis needs reconnecting",
                      "Askesis now has accounts. Make a device key under Notifications on the Askesis page, "
                      "then run: .venv\\Scripts\\python -m askesis.connect",
                      app_id=notify.APP_ID)
        return
    url = config["url"] if config else LOCAL_URL
    if already_running():
        webbrowser.open(url)
        return

    stop = threading.Event()
    server = None
    if config:
        threading.Thread(target=cloud_loop, args=(config, stop), daemon=True).start()
    else:
        store = Store()
        server = make_server(store, PORT)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        threading.Thread(target=local_loop, args=(store, stop), daemon=True).start()

    def quit_app(icon):
        stop.set()
        if server:
            server.shutdown()
        icon.stop()

    icon = pystray.Icon(
        "askesis",
        Image.open(notify.ICON),
        "Askesis" if config else "Askesis (local)",
        menu=pystray.Menu(
            pystray.MenuItem("Open Askesis", lambda: webbrowser.open(url), default=True),
            pystray.MenuItem("Test sound", notify.play_alert),
            pystray.MenuItem("Quit", quit_app),
        ),
    )
    icon.run()


if __name__ == "__main__":
    main()

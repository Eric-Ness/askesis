"""Starts Askesis: the local server, the nudge loop and the tray icon."""
import socket
import threading
import webbrowser
from datetime import datetime

import pystray
from PIL import Image

from . import core, notify
from .server import make_server
from .store import Store

PORT = 8730
BASE_URL = f"http://127.0.0.1:{PORT}"
TICK_SECONDS = 5


def already_running():
    with socket.socket() as s:
        return s.connect_ex(("127.0.0.1", PORT)) == 0


def nudge_loop(store, stop):
    while not stop.is_set():
        with store.lock:
            events = core.tick(store.data, datetime.now())
            if events:
                store.save()
            settings = dict(store.data["settings"])
        for event in events:
            try:
                notify.show(event, settings, BASE_URL)
            except Exception as error:  # a failed notification shouldn't stop the loop
                print("notification failed:", error)
        stop.wait(TICK_SECONDS)


def main():
    if already_running():
        webbrowser.open(BASE_URL)
        return

    store = Store()
    try:
        notify.register_app_id()
    except OSError as error:
        print("couldn't register notification name:", error)

    server = make_server(store, PORT)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    stop = threading.Event()
    threading.Thread(target=nudge_loop, args=(store, stop), daemon=True).start()

    def quit_app(icon):
        stop.set()
        server.shutdown()
        icon.stop()

    icon = pystray.Icon(
        "askesis",
        Image.open(notify.ICON),
        "Askesis",
        menu=pystray.Menu(
            pystray.MenuItem("Open Askesis", lambda: webbrowser.open(BASE_URL), default=True),
            pystray.MenuItem("Quit", quit_app),
        ),
    )
    icon.run()


if __name__ == "__main__":
    main()

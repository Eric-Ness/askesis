"""Askesis.exe, the packaged Windows app. It only works with an Askesis account.

With no saved connection it shows a window to paste a device key. Once
connected it sits in the tray, collects nudges and starts with Windows. If the
key stops working it shows the window again.

Built by tools/build_windows.py. From source, `python -m askesis.packaged`
runs the same thing; `python -m askesis.app` is unchanged.
"""
import ctypes
import hashlib
import shutil
import sys
import threading
import webbrowser
from pathlib import Path

import keyring
import pystray
from PIL import Image

from askesis import app, cloud, connect_window, notify, startup
from askesis.store import data_dir

MB_YESNO = 0x04
MB_ICONQUESTION = 0x20
MB_TOPMOST = 0x40000
IDYES = 6
CSIDL_APPDATA = 0x1A
ERROR_ALREADY_EXISTS = 183

STOPPED_WORKING = ("This PC's key stopped working. It may have been removed on the Askesis page. "
                   "Make a new one and paste it here.")
OLD_CONNECTION = "This PC was connected before Askesis had accounts. Make a device key and paste it here."


def frozen():
    return bool(getattr(sys, "frozen", False))


def exe_path():
    return str(Path(sys.executable).resolve())


def use_lasting_icon():
    """The bundled files vanish when the exe exits, so keep a copy of the icon for Windows to show."""
    bundled = notify.ICON
    if not frozen() or not bundled.exists():
        return
    copy = data_dir() / "icon.png"
    try:
        copy.parent.mkdir(parents=True, exist_ok=True)
        if not copy.exists() or copy.stat().st_size != bundled.stat().st_size:
            shutil.copyfile(bundled, copy)
        notify.ICON = copy
    except OSError:
        pass


def profile_data_dir():
    """%APPDATA%\\Askesis as Windows itself has it, even if the APPDATA variable was changed."""
    buffer = ctypes.create_unicode_buffer(260)
    if ctypes.windll.shell32.SHGetFolderPathW(None, CSIDL_APPDATA, None, 0, buffer) != 0:
        return None
    return Path(buffer.value) / "Askesis"


def mutex_name(folder, usual):
    """One copy per data folder. The usual folder shares its name with the source version, so the two never run together."""
    if usual is not None and str(folder).lower() == str(usual).lower():
        return "Local\\Askesis"
    return "Local\\Askesis-" + hashlib.sha1(str(folder).lower().encode("utf-8")).hexdigest()[:12]


def already_running():
    name = mutex_name(data_dir(), profile_data_dir())
    # A named mutex lives as long as this process, so a second copy can tell.
    ctypes.windll.kernel32.CreateMutexW(None, False, name)
    return ctypes.windll.kernel32.GetLastError() == ERROR_ALREADY_EXISTS


def ask_yes_no(text):
    return ctypes.windll.user32.MessageBoxW(None, text, "Askesis", MB_YESNO | MB_ICONQUESTION | MB_TOPMOST) == IDYES


def run_tray(config):
    """Show the tray icon and collect nudges. Returns why it stopped: "quit", "disconnected" or "unauthorized"."""
    stop = threading.Event()
    outcome = {"reason": "quit"}

    def end(icon, reason):
        outcome["reason"] = reason
        stop.set()
        icon.stop()

    def poll(icon):
        while not stop.is_set():
            try:
                result = cloud.fetch_notifications(config)
                app.show_all(result["events"], result["settings"], config["url"])
            except PermissionError:
                end(icon, "unauthorized")
                return
            except Exception as error:  # offline or asleep: try again next time
                print("couldn't reach Askesis:", error)
            stop.wait(app.CLOUD_POLL_SECONDS)

    def setup(icon):
        icon.visible = True
        poll(icon)

    def toggle_startup(icon, item):
        if startup.is_enabled(exe_path()):
            startup.disable()
        else:
            startup.enable(exe_path())

    def disconnect(icon, item):
        if ask_yes_no("Disconnect this PC from Askesis? It will stop getting nudges until you paste a new key."):
            cloud.forget()
            startup.disable()
            end(icon, "disconnected")

    items = [
        pystray.MenuItem("Open Askesis", lambda: webbrowser.open(config["url"]), default=True),
        pystray.MenuItem("Test sound", notify.play_alert),
    ]
    if frozen():
        items.append(pystray.MenuItem("Start with Windows", toggle_startup,
                                      checked=lambda item: startup.is_enabled(exe_path())))
    items += [
        pystray.MenuItem("Disconnect this PC", disconnect),
        pystray.MenuItem("Quit", lambda icon: end(icon, "quit")),
    ]
    icon = pystray.Icon("askesis", Image.open(notify.ICON), "Askesis", menu=pystray.Menu(*items))
    icon.run(setup=setup)
    stop.set()
    return outcome["reason"]


def main():
    # Found by entry points from source; named outright here because a bundled exe can't always find them.
    from keyring.backends.Windows import WinVaultKeyring
    keyring.set_keyring(WinVaultKeyring())

    use_lasting_icon()
    try:
        notify.register_app_id()
    except OSError as error:
        print("couldn't register notification name:", error)

    message = None
    try:
        config = cloud.load_config()
    except cloud.NeedsReconnect:
        config, message = None, OLD_CONNECTION

    if already_running():
        webbrowser.open(config["url"] if config else connect_window.DEFAULT_URL)
        return
    if config and frozen():
        startup.follow(exe_path())

    while True:
        if not config:
            config = connect_window.ask(message, icon=notify.ICON)
            if not config:
                return
            if frozen():
                startup.enable(exe_path())
            try:
                where = "It runs in the tray and starts with Windows." if frozen() else "It runs in the tray."
                notify.notify("Askesis is connected", where, app_id=notify.APP_ID)
            except Exception as error:
                print("notification failed:", error)
        reason = run_tray(config)
        if reason == "quit":
            return
        config = None
        message = STOPPED_WORKING if reason == "unauthorized" else None


if __name__ == "__main__":
    main()

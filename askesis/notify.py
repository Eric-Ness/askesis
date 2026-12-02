"""Windows notifications. Buttons open links on the local server, so a click
works even though the notification has no callback into this process."""
import winreg
import winsound
from pathlib import Path
from urllib.parse import quote

from win11toast import notify

from .core import minutes_for

APP_ID = "Askesis"
ICON = Path(__file__).parent.parent / "web" / "icon.png"
# Made by tools/make_alert_sound.py.
SOUND = Path(__file__).parent / "sounds" / "alert.wav"


def play_alert():
    """Play the alert chime without waiting for it to finish."""
    winsound.PlaySound(str(SOUND), winsound.SND_FILENAME | winsound.SND_ASYNC | winsound.SND_NODEFAULT)


def register_app_id():
    """Register a display name and icon so notifications say "Askesis", not "Python"."""
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, rf"Software\Classes\AppUserModelId\{APP_ID}") as key:
        winreg.SetValueEx(key, "DisplayName", 0, winreg.REG_SZ, "Askesis")
        if ICON.exists():
            winreg.SetValueEx(key, "IconUri", 0, winreg.REG_SZ, str(ICON))


def _link(base_url, action, habit):
    return f"{base_url}/{action}?habit={quote(habit)}"


def show(event, settings, base_url):
    if event["kind"] == "test":
        loud = settings.get("sound", True)
        notify("Askesis test", "Notifications are working on this PC.", on_click=base_url, app_id=APP_ID,
               tag="askesistest", group="askesis", icon=str(ICON) if ICON.exists() else None,
               audio={"silent": "true"} if loud else None)
        if loud:
            play_alert()
        return
    habit = event["habit"]
    if event["kind"] == "finished":
        upcoming = event["next"]
        title = f"{habit} done ✓"
        if upcoming:
            minutes = minutes_for(settings, upcoming)
            body = f"Next up: {upcoming}, {minutes} minutes."
            buttons = [_button(f"Start {upcoming}", _link(base_url, "start", upcoming)),
                       _button("Skip", _link(base_url, "skip", upcoming))]
            tag = upcoming
        else:
            body = "That's the block finished." if _in_block(settings, habit) else "Checked off for today."
            buttons = []
            tag = habit
    else:
        minutes = minutes_for(settings, habit)
        title = f"Time for {habit}" if event["reminder"] == 0 else f"Still time for {habit}"
        body = f"Just {minutes} minutes. Start the timer and it counts."
        buttons = [_button(f"Start {minutes} min", _link(base_url, "start", habit)),
                   _button("Skip today", _link(base_url, "skip", habit))]
        tag = habit
    # Our own chime replaces Windows' quieter notification sound, rather than playing over it.
    loud = settings.get("sound", True)
    # A reminder with the same tag replaces the earlier notification instead of stacking.
    notify(title, body, on_click=base_url, buttons=buttons, app_id=APP_ID,
           tag=_tag(tag), group="askesis", icon=str(ICON) if ICON.exists() else None,
           audio={"silent": "true"} if loud else None)
    if loud:
        play_alert()


def _button(label, url):
    return {"activationType": "protocol", "arguments": url, "content": label}


def _in_block(settings, habit):
    return any(item["habit"] == habit for item in settings["block"])


def _tag(habit):
    return "".join(ch for ch in habit.lower() if ch.isalnum())[:16] or "askesis"

"""Starting the packaged Askesis.exe when the person signs in to Windows.

It's a value under the current user's Run key that points at the exe, so
moving the exe and starting it again moves the entry with it. Running from
source uses install-startup.ps1 instead and never touches this.
"""
import winreg

RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
VALUE_NAME = "Askesis"


def command(exe):
    return f'"{exe}"'


def current(key=RUN_KEY):
    """The saved start command, or None if there isn't one."""
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key) as handle:
            value, _ = winreg.QueryValueEx(handle, VALUE_NAME)
            return value
    except FileNotFoundError:
        return None


def is_enabled(exe, key=RUN_KEY):
    saved = current(key)
    return saved is not None and saved.strip().lower() == command(exe).lower()


def enable(exe, key=RUN_KEY):
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, key) as handle:
        winreg.SetValueEx(handle, VALUE_NAME, 0, winreg.REG_SZ, command(exe))


def disable(key=RUN_KEY):
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key, 0, winreg.KEY_SET_VALUE) as handle:
            winreg.DeleteValue(handle, VALUE_NAME)
    except FileNotFoundError:
        pass


def follow(exe, key=RUN_KEY):
    """If starting with Windows is on but points at an old copy of the exe, point it at this one."""
    if current(key) is not None and not is_enabled(exe, key):
        enable(exe, key)

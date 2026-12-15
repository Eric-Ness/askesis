"""Connects the tray app to a person's Askesis account on Cloudflare.

The app signs in with a device key made under Notifications on the Askesis
page. The address is kept in %APPDATA%\\Askesis\\cloud.json and the key in
Windows Credential Manager.
"""
import json
import os
import urllib.error
import urllib.request

import keyring

from .store import data_dir

CONFIG = data_dir() / "cloud.json"
# ASKESIS_KEYRING_SERVICE lets a test build keep its key apart from the one this PC really uses.
SERVICE = os.environ.get("ASKESIS_KEYRING_SERVICE") or "Askesis"
KEY_NAME = "device-key"


class NeedsReconnect(Exception):
    """This PC was connected the old way, with a shared Cloudflare service token."""


def load_config():
    """The saved connection, or None if this PC isn't connected."""
    if not CONFIG.exists():
        return None
    config = json.loads(CONFIG.read_text(encoding="utf-8"))
    if "client_id" in config:
        raise NeedsReconnect()
    key = keyring.get_password(SERVICE, KEY_NAME)
    if not key:
        return None
    return {"url": config["url"], "key": key}


def save_config(url, key):
    CONFIG.parent.mkdir(parents=True, exist_ok=True)
    old = json.loads(CONFIG.read_text(encoding="utf-8")) if CONFIG.exists() else {}
    CONFIG.write_text(json.dumps({"url": url.rstrip("/")}, indent=2), encoding="utf-8")
    keyring.set_password(SERVICE, KEY_NAME, key)
    # Tidy away the old service-token secret, if this PC had one.
    if old.get("client_id"):
        try:
            keyring.delete_password(SERVICE, old["client_id"])
        except keyring.errors.PasswordDeleteError:
            pass


def forget():
    """Disconnect this PC: remove the saved key and address."""
    try:
        keyring.delete_password(SERVICE, KEY_NAME)
    except keyring.errors.PasswordDeleteError:
        pass
    CONFIG.unlink(missing_ok=True)


def fetch_notifications(config):
    """New notifications for this person and their settings: {"email", "events": [...], "settings": {...}}."""
    request = urllib.request.Request(
        config["url"] + "/api/device/notifications",
        headers={"Authorization": f"Bearer {config['key']}", "User-Agent": "Askesis tray"},
    )
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        if error.code == 401:
            raise PermissionError("Askesis didn't recognise this device key. It may have been removed.") from error
        raise

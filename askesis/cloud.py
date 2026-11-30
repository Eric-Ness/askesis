"""Connects the tray app to Askesis on Cloudflare.

The app signs in with a Cloudflare Access service token. The client ID is kept
in %APPDATA%\\Askesis\\cloud.json and the secret in Windows Credential Manager.
"""
import json
import urllib.request

import keyring

from .store import data_dir

CONFIG = data_dir() / "cloud.json"
SERVICE = "Askesis"


def load_config():
    """The saved connection, or None if this PC isn't connected."""
    if not CONFIG.exists():
        return None
    config = json.loads(CONFIG.read_text(encoding="utf-8"))
    secret = keyring.get_password(SERVICE, config["client_id"])
    if not secret:
        return None
    return {**config, "client_secret": secret}


def save_config(url, client_id, client_secret):
    CONFIG.parent.mkdir(parents=True, exist_ok=True)
    CONFIG.write_text(json.dumps({"url": url.rstrip("/"), "client_id": client_id}, indent=2), encoding="utf-8")
    keyring.set_password(SERVICE, client_id, client_secret)


def fetch_notifications(config):
    """New notifications and the current settings: {"events": [...], "settings": {...}}."""
    request = urllib.request.Request(
        config["url"] + "/api/notifications",
        headers={
            "CF-Access-Client-Id": config["client_id"],
            "CF-Access-Client-Secret": config["client_secret"],
            "User-Agent": "Askesis tray",
        },
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        if "application/json" not in response.headers.get("Content-Type", ""):
            # Access sends its login page instead when the token isn't accepted.
            raise PermissionError("Cloudflare Access didn't accept the service token")
        return json.load(response)

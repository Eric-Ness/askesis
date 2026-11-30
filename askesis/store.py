"""Saves Askesis data as one JSON file in %APPDATA%\\Askesis."""
import json
import os
import threading
from pathlib import Path

from . import core


def data_dir():
    custom = os.environ.get("ASKESIS_DATA")
    if custom:
        return Path(custom)
    return Path(os.environ.get("APPDATA", Path.home())) / "Askesis"


class Store:
    def __init__(self, path=None):
        self.path = Path(path) if path else data_dir() / "data.json"
        self.lock = threading.RLock()
        self.data = self._load()

    def _load(self):
        if not self.path.exists():
            return core.new_data()
        data = json.loads(self.path.read_text(encoding="utf-8"))
        fresh = core.new_data()
        for key, value in fresh.items():
            data.setdefault(key, value)
        # Settings added in later versions get their defaults.
        data["settings"] = {**core.DEFAULT_SETTINGS, **data["settings"]}
        return data

    def save(self):
        with self.lock:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps(self.data, indent=2), encoding="utf-8")
            os.replace(tmp, self.path)

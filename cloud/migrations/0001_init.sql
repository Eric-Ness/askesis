-- One row holding all tracker data as JSON. `version` stops two writers overwriting each other.
CREATE TABLE state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  data TEXT NOT NULL,
  version INTEGER NOT NULL
);

-- Notifications waiting for the Windows tray app to collect them.
CREATE TABLE outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created TEXT NOT NULL,
  event TEXT NOT NULL,
  delivered INTEGER NOT NULL DEFAULT 0
);

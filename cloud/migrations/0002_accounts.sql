-- Accounts for more than one person. Everyone is identified by their email,
-- in lower case, as Cloudflare Access reports it after sign-in.

-- People who may sign in. A row is an invite until `joined` is set on first sign-in.
CREATE TABLE users (
  email TEXT PRIMARY KEY,
  invited_by TEXT,
  created TEXT NOT NULL,
  joined TEXT,
  last_seen TEXT
);

-- Each person's tracker data as JSON, with the same `version` check as before.
CREATE TABLE user_state (
  email TEXT PRIMARY KEY REFERENCES users(email) ON DELETE CASCADE,
  data TEXT NOT NULL,
  version INTEGER NOT NULL
);

-- Windows tray apps. Only a SHA-256 of each key is kept, so the database never holds a usable key.
-- `outbox_cursor` is the last outbox row this device has collected, so each device gets every notification once.
CREATE TABLE devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL REFERENCES users(email) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  outbox_cursor INTEGER NOT NULL DEFAULT 0,
  created TEXT NOT NULL,
  last_seen TEXT
);

-- Browsers and phones that turned on web push.
CREATE TABLE push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL REFERENCES users(email) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  label TEXT,
  created TEXT NOT NULL
);

-- Eric's existing data becomes his account. He is the first user and the admin.
INSERT INTO users (email, invited_by, created, joined)
VALUES ('admin@example.com', NULL, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));

INSERT INTO user_state (email, data, version)
SELECT 'admin@example.com', data, version FROM state WHERE id = 1;

-- Notifications for a person's tray apps. Older ones were all Eric's.
ALTER TABLE outbox ADD COLUMN email TEXT;
UPDATE outbox SET email = 'admin@example.com';
CREATE INDEX outbox_by_email ON outbox (email, id);

DROP TABLE state;

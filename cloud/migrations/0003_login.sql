-- Usernames and passwords instead of Cloudflare Access. `users.email` stays the account key
-- every other table uses; for people added from now on it holds their username.
-- A user with no hash hasn't used their setup link yet.
ALTER TABLE users ADD COLUMN username TEXT;
ALTER TABLE users ADD COLUMN salt TEXT;
ALTER TABLE users ADD COLUMN hash TEXT;
ALTER TABLE users ADD COLUMN iterations INTEGER;
CREATE UNIQUE INDEX users_username ON users (username);
-- Only hashes of session tokens and setup codes are kept.
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, email TEXT NOT NULL REFERENCES users(email) ON DELETE CASCADE, expires INTEGER NOT NULL);
CREATE TABLE setup_codes (code_hash TEXT PRIMARY KEY, email TEXT NOT NULL REFERENCES users(email) ON DELETE CASCADE, expires INTEGER NOT NULL);
-- Sign-in attempts, to slow down guessing.
CREATE TABLE attempts (key TEXT PRIMARY KEY, count INTEGER NOT NULL, resets INTEGER NOT NULL);

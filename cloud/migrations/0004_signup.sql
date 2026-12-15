-- Open sign-up. Anyone can make an account, so each one gets a recovery code instead of an admin-made
-- setup link when they forget their password. Only a hash of the code is kept.
ALTER TABLE users ADD COLUMN recovery_hash TEXT;

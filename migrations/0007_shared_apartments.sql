-- Several people can share one meter, called an apartment in the app. meters.user_id is the manager.
-- Safe to apply while the previous version of the Worker is still running.
-- Everyone in an apartment, the manager included. (The table `members` is something else: who may sign in.)
CREATE TABLE IF NOT EXISTS meter_people (
  meter_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,                      -- what the others see
  joined_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT '{}',       -- JSON: their last messages, and `own`: their own row for this number, paused while they're in
  PRIMARY KEY (meter_id, user_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS meter_people_user ON meter_people (user_id);
-- An invitation works once, so it's deleted when it's used. The code is stored only as a SHA-256 hash.
CREATE TABLE IF NOT EXISTS meter_invites (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  meter_id TEXT NOT NULL,
  user_id TEXT NOT NULL,                   -- who made it
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS meter_invites_meter ON meter_invites (meter_id);
CREATE INDEX IF NOT EXISTS meter_invites_user ON meter_invites (user_id);
-- Messages waiting to be sent to people in an apartment: one run can't make enough requests for all of them.
CREATE TABLE IF NOT EXISTS outbox (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  meter_id TEXT,                           -- NULL for someone who has just left it
  message TEXT NOT NULL,                   -- JSON, in their language
  tries INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS outbox_next ON outbox (next_at);
CREATE INDEX IF NOT EXISTS outbox_user ON outbox (user_id, meter_id);
-- Invitation codes someone tries are limited like the numbers they try, but counted apart.
ALTER TABLE lookups ADD COLUMN kind TEXT NOT NULL DEFAULT 'number';

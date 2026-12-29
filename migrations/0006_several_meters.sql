-- One person can follow several meters: every meter with active = 1 is read and shown.
-- Safe to apply while the previous version of the Worker is still running.
DROP INDEX IF EXISTS meters_one_active;
CREATE INDEX IF NOT EXISTS meters_user ON meters (user_id, active);
ALTER TABLE meters ADD COLUMN name TEXT;                          -- what the person calls it; NULL shows the number
ALTER TABLE meters ADD COLUMN added_at INTEGER NOT NULL DEFAULT 0; -- the order they're shown in

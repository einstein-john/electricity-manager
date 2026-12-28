-- Phones and computers that get notifications (web push). One row per device, tied to the person
-- and the sign-in it was turned on with. The key pair for sending is in meta ('vapid').
CREATE TABLE IF NOT EXISTS push_devices (
  endpoint TEXT PRIMARY KEY,               -- the address the browser's push service gave this device
  user_id TEXT NOT NULL,
  session_hash TEXT NOT NULL,              -- signing out on the device removes the row
  p256dh TEXT NOT NULL,                    -- the device's public key and secret, to encrypt for it
  auth TEXT NOT NULL,
  amounts INTEGER NOT NULL DEFAULT 0,      -- 1 = may show TL amounts on the lock screen
  seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS push_devices_user ON push_devices (user_id, seen_at);
CREATE INDEX IF NOT EXISTS push_devices_session ON push_devices (session_hash);

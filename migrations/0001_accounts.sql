-- People who may sign in. Tokens and codes are stored only as SHA-256 hashes.
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,                       -- lower case; NULL until the owner's address is known
  is_owner INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
-- Who is allowed in when SIGNUP = "invite" (the owner always is).
CREATE TABLE IF NOT EXISTS members (email TEXT PRIMARY KEY, added_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS logins (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  ip TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS logins_email ON logins (email, created_at);
CREATE INDEX IF NOT EXISTS logins_ip ON logins (ip, created_at);
CREATE TABLE IF NOT EXISTS sessions (
  hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
-- A person's meters. One is active at a time; changing number keeps the old one's history.
CREATE TABLE IF NOT EXISTS meters (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  account TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'prepaid',
  active INTEGER NOT NULL DEFAULT 1,
  low_limit REAL,                          -- TL; NULL uses Kıb-Tek's own warning limit
  next_read_at INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT '{}',       -- JSON: last run, last error, last messages
  corrections TEXT NOT NULL DEFAULT '{}',  -- JSON: {payments, chargeAt}
  UNIQUE (user_id, account, type)
);
CREATE UNIQUE INDEX IF NOT EXISTS meters_one_active ON meters (user_id) WHERE active = 1;
CREATE INDEX IF NOT EXISTS meters_due ON meters (active, next_read_at);
CREATE TABLE IF NOT EXISTS readings (
  meter_id TEXT NOT NULL,
  t INTEGER NOT NULL,
  b REAL,                                  -- TL; NULL when Kıb-Tek showed no amount (postpaid)
  active INTEGER,                          -- meter on/off, NULL if unknown
  PRIMARY KEY (meter_id, t)
) WITHOUT ROWID;
-- Number checks per person, so the app can't be used to look up other people's meters.
CREATE TABLE IF NOT EXISTS lookups (user_id TEXT NOT NULL, t INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS lookups_user ON lookups (user_id, t);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);

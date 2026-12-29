-- People's own Telegram bots, one per person. chat_id is NULL until they press Start in their bot.
CREATE TABLE IF NOT EXISTS telegram_bots (
  user_id TEXT PRIMARY KEY,
  token TEXT NOT NULL,                     -- encrypted, see seal() in src/util.js
  bot TEXT NOT NULL,                       -- the bot's username, without the @
  code TEXT NOT NULL,                      -- what their Start button sends, to find the right chat
  chat_id TEXT,
  reports INTEGER NOT NULL DEFAULT 0,      -- 1 = also wants the routine reports
  broken INTEGER NOT NULL DEFAULT 0,       -- 1 = Telegram refused the last message
  set_at INTEGER NOT NULL
);

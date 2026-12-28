-- Bug reports and feature requests sent from the app. The text itself is only in the GitHub issue;
-- this counts them per person and lets the owner find who sent one. Nothing here is shown publicly.
CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,                      -- 'bug' or 'feature'
  issue INTEGER,                           -- GitHub issue number; NULL while it's being created
  t INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS feedback_user ON feedback (user_id, t);
CREATE INDEX IF NOT EXISTS feedback_t ON feedback (t);

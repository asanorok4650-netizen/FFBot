-- /warn: 警告の記録(1件1行。取り消しは revoked_at を入れるだけで、行は消さない)
CREATE TABLE IF NOT EXISTS warnings (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id     TEXT    NOT NULL,
  user_id      TEXT    NOT NULL,
  moderator_id TEXT    NOT NULL,
  reason       TEXT    NOT NULL,
  points       INTEGER NOT NULL DEFAULT 1,
  link         TEXT,
  created_at   INTEGER NOT NULL,
  revoked_at   INTEGER,
  revoked_by   TEXT
);
CREATE INDEX IF NOT EXISTS idx_warnings_user ON warnings (guild_id, user_id, created_at);

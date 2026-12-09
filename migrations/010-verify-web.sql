-- 認証の Web認証(サブ垢対策): 端末ID・フィンガープリント・IP の HMAC(生の値は保存しない)。180日で消す
CREATE TABLE IF NOT EXISTS verify_marks (
  guild_id   TEXT    NOT NULL,
  kind       TEXT    NOT NULL,
  hash       TEXT    NOT NULL,
  user_id    TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (guild_id, kind, hash, user_id)
);
CREATE INDEX IF NOT EXISTS idx_verify_marks_created ON verify_marks (created_at);

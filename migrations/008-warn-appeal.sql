-- /warn の異議申し立て: 警告1件につき1行(PRIMARY KEY で、同じ警告の申し立ては1回だけ)
CREATE TABLE IF NOT EXISTS warn_appeals (
  warning_id    INTEGER PRIMARY KEY,
  guild_id      TEXT    NOT NULL,
  user_id       TEXT    NOT NULL,
  channel_id    TEXT,
  state         TEXT    NOT NULL DEFAULT 'open',
  timeout_until INTEGER,
  role_id       TEXT,
  created_at    INTEGER NOT NULL,
  decided_at    INTEGER,
  decided_by    TEXT
);
CREATE INDEX IF NOT EXISTS idx_warn_appeals_user ON warn_appeals (guild_id, user_id, state);
CREATE INDEX IF NOT EXISTS idx_warn_appeals_role ON warn_appeals (role_id, timeout_until);

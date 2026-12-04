-- /rr dashboard の選択中の内容を覆えておくテーブルを追加する。すでに作成済みのDBに対して一度だけ流す:
--   wrangler d1 execute ffbot --remote --file=migrations/004-rr-dashboard.sql
-- (内容は schema.sql の rr_sessions と同じ。何度流しても壊れない)
CREATE TABLE IF NOT EXISTS rr_sessions (
  message_id     TEXT PRIMARY KEY,
  view           TEXT NOT NULL DEFAULT 'main',
  target         TEXT,
  target_channel TEXT,
  emoji_key      TEXT,
  emoji_label    TEXT,
  add_roles      TEXT NOT NULL DEFAULT '[]',
  remove_roles   TEXT NOT NULL DEFAULT '[]',
  group_name     TEXT,
  group_roles    TEXT NOT NULL DEFAULT '[]',
  updated_at     INTEGER NOT NULL
);

-- リアクションロール(/rr)のテーブルを追加する。すでに作成済みのDBに対して一度だけ流す:
--   wrangler d1 execute ffbot --remote --file=migrations/002-rr.sql
-- (内容は schema.sql の rr_ のテーブルと同じ。何度流しても壊れない)
CREATE TABLE IF NOT EXISTS rr_panels (
  message_id TEXT PRIMARY KEY,
  guild_id   TEXT NOT NULL,
  channel_id TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rr_panels_guild ON rr_panels (guild_id);

CREATE TABLE IF NOT EXISTS rr_bindings (
  message_id   TEXT NOT NULL,
  emoji_key    TEXT NOT NULL,
  emoji_label  TEXT NOT NULL,
  add_roles    TEXT NOT NULL DEFAULT '[]',
  remove_roles TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (message_id, emoji_key)
);

CREATE TABLE IF NOT EXISTS rr_groups (
  guild_id   TEXT NOT NULL,
  role_id    TEXT NOT NULL,
  group_name TEXT NOT NULL,
  PRIMARY KEY (guild_id, role_id)
);

CREATE TABLE IF NOT EXISTS rr_lock (
  lock_key TEXT PRIMARY KEY,
  until    INTEGER NOT NULL
);

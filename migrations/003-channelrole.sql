-- /channelrole のダッシュボード(セレクトメニュー)で、選択中の内容を覆えておくテーブルを追加する。すでに作成済みのDBに対して一度だけ流す:
--   wrangler d1 execute ffbot --remote --file=migrations/003-channelrole.sql
-- (内容は schema.sql の cr_sessions と同じ。何度流しても壊れない)
CREATE TABLE IF NOT EXISTS cr_sessions (
  message_id TEXT PRIMARY KEY,
  channels   TEXT NOT NULL DEFAULT '[]',
  roles      TEXT NOT NULL DEFAULT '[]',
  mode       TEXT,
  updated_at INTEGER NOT NULL
);

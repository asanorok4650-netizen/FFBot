-- /secure honeypot: 警告文のメッセージIDと、捕まえた数(チャンネルごと)
CREATE TABLE IF NOT EXISTS honeypot_posts (
  channel_id TEXT PRIMARY KEY,
  guild_id   TEXT    NOT NULL,
  message_id TEXT,
  caught     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_honeypot_posts_guild ON honeypot_posts (guild_id);

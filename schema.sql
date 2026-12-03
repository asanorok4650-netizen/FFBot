-- bump状態のテーブル(D1: ffbot)。サーバー×ボードごとに1行
-- 適用: wrangler d1 execute ffbot --remote --file=schema.sql
-- phase: watching(bump待ち) / cooldown(通知待ち)
-- last_seen: この時刻より後のbumpだけを拾う基準(ms) / bumped_at: 直近のbump時刻(ms)
CREATE TABLE IF NOT EXISTS bump_state (
  guild_id  TEXT    NOT NULL,
  board     TEXT    NOT NULL,
  phase     TEXT    NOT NULL DEFAULT 'watching',
  last_seen INTEGER NOT NULL DEFAULT 0,
  bumped_at INTEGER,
  PRIMARY KEY (guild_id, board)
);

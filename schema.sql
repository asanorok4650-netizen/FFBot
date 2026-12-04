-- bump状態のテーブル(D1: ffbot)。サーバー×ボードごとに1行
-- 新規作成: wrangler d1 execute ffbot --remote --file=schema.sql
-- すでに作成済みのDBは、migrations/ の未適用のものを順に流す(今回は 001-claimed-at.sql)
-- phase: watching(bump待ち) / cooldown(通知待ち) / notifying(通知を送信中。claimed_at から2分たつと別の呼び出しが取り直せる)
-- last_seen: この時刻より後のbumpだけを拾う基準(ms) / bumped_at: 直近のbump時刻(ms) / claimed_at: 通知の送信権を取った時刻(ms)
CREATE TABLE IF NOT EXISTS bump_state (
  guild_id   TEXT    NOT NULL,
  board      TEXT    NOT NULL,
  phase      TEXT    NOT NULL DEFAULT 'watching',
  last_seen  INTEGER NOT NULL DEFAULT 0,
  bumped_at  INTEGER,
  claimed_at INTEGER,
  PRIMARY KEY (guild_id, board)
);

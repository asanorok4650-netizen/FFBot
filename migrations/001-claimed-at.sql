-- 既存のDB(ffbot)に、通知の送信権用の列を足す。コードをデプロイする前に1回だけ流す
-- wrangler d1 execute ffbot --remote --file=migrations/001-claimed-at.sql
-- (同じ列を2回足すとエラーになるので、流すのは1回だけ。新規作成のDBは schema.sql に含まれている)
ALTER TABLE bump_state ADD COLUMN claimed_at INTEGER;

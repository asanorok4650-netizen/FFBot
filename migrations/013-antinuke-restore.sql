-- Anti-Nuke の巻き戻し: 事件ごとの進み具合
-- restore_status = NULL(未実行)/ running(実行中。毎分の cron が続きを進める)/ done
-- restore_by = 巻き戻しを始めた人 / restore_map = 作り直したロール・チャンネルの古いID → 新しいID(JSON { r, c, pos })
-- restore_lease = 処理中の目印(この時刻まで、ほかの呼び出しは処理しない)
ALTER TABLE nuke_incidents ADD COLUMN restore_status TEXT;
ALTER TABLE nuke_incidents ADD COLUMN restore_by TEXT;
ALTER TABLE nuke_incidents ADD COLUMN restore_map TEXT;
ALTER TABLE nuke_incidents ADD COLUMN restore_lease INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_nuke_incidents_restore ON nuke_incidents (restore_status);

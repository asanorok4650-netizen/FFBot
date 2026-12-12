-- 投票(/poll)の票を、リアクションを付け外しした順番で扱う
-- at:     Gateway がリアクションの付け外しを受け取った時刻(ms)。Worker では処理が並ぶため、届いた順と押した順が入れ替わることがある
-- active: 1 = 票 / 0 = 外した(外した記録を残し、あとから届いた古い「付けた」で票が戻らないようにする)
ALTER TABLE poll_votes ADD COLUMN at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE poll_votes ADD COLUMN active INTEGER NOT NULL DEFAULT 1;

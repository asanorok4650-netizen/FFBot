-- 投票(/poll)
-- polls:      投票1件(ID は投票のメッセージID)。options は選択肢の JSON 配列 [{ k: 照合用のキー, l: 表示, a: リアクションAPI用, t: 文 }]
--             results = live(集計中も表示)/ hidden(締め切りまで隠す)/ reactions(リアクションの数だけ)
--             voter_role = 投票できるロール(NULL で全員)/ notify = 締め切ったときのメンション(u<ID> か r<ID>)/ strip = 選択肢以外のリアクションを外す
--             status = open / closed、dirty = 集計の表示を書き直す必要がある(毎分の cron がまとめて書き直す)
--             締め切りから30日たつと、投票ごと消す(メッセージの結果の表示は残る)
-- poll_votes: 票1つ(1人が選んだ選択肢1つ)。seq の大きいものが新しい(最後に付けた n 個だけ残す)
CREATE TABLE IF NOT EXISTS polls (
  message_id  TEXT    PRIMARY KEY,
  guild_id    TEXT    NOT NULL,
  channel_id  TEXT    NOT NULL,
  creator     TEXT    NOT NULL,
  question    TEXT    NOT NULL,
  description TEXT,
  options     TEXT    NOT NULL,
  max_choices INTEGER NOT NULL,
  closes_at   INTEGER,
  results     TEXT    NOT NULL,
  voter_role  TEXT,
  notify      TEXT,
  strip       INTEGER NOT NULL DEFAULT 1,
  status      TEXT    NOT NULL DEFAULT 'open',
  dirty       INTEGER NOT NULL DEFAULT 0,
  closed_at   INTEGER,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_polls_status ON polls (status, closes_at);
CREATE TABLE IF NOT EXISTS poll_votes (
  seq     INTEGER PRIMARY KEY AUTOINCREMENT,
  poll_id TEXT    NOT NULL,
  user_id TEXT    NOT NULL,
  emoji   TEXT    NOT NULL,
  UNIQUE (poll_id, user_id, emoji)
);
CREATE INDEX IF NOT EXISTS idx_poll_votes_poll ON poll_votes (poll_id, emoji);

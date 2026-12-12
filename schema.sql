-- bump状態のテーブル(D1: ffbot)。サーバー×ボードごとに1行
-- 新規作成: wrangler d1 execute ffbot --remote --file=schema.sql
-- すでに作成済みのDBは、migrations/ の未適用のものを順に流す(001-claimed-at.sql、002-rr.sql、003-channelrole.sql、004-rr-dashboard.sql、005-lockdown.sql、006-honeypot.sql、007-warn.sql、008-warn-appeal.sql、009-warn-appeal-retry.sql、010-verify-web.sql、011-antinuke.sql、012-antinuke-quarantine.sql、013-antinuke-restore.sql、014-poll.sql、015-poll-order.sql)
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

-- リアクションロール(/rr)
-- rr_panels:   リアクションロールを割り当てたメッセージ(テーブル名は旧名のまま。中身はメッセージIDごとの登録)
-- rr_bindings: メッセージ×絵文字ごとの割り当て。add_roles / remove_roles はロールIDのJSON配列(1つのリアクションで複数ロールを付与・削除できる)
--              emoji_key は絵文字の照合用(通常の絵文字はその文字、カスタム絵文字はID) / emoji_label は表示用(元の入力)
-- rr_groups:   排他ロールグループ。同じ group_name のロールは、/rr 経由では1つしか持てない(最後に取ったものが残る)
-- rr_lock:     同じ人のリアクションを1件ずつ順番に処理するための目印(until を過ぎたら無効)
-- rr_sessions: /rr dashboard の選択中の内容(ダッシュボードのメッセージIDごと。1日を過ぎたら書き込みのついでに消す)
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

-- /channelrole のダッシュボード: メッセージ(本人だけに見える)ごとの選択中の内容。channels / roles はIDのJSON配列、mode は allow / read-only / deny / reset
-- 1日を過ぎたものは、書き込みのついでに消す
CREATE TABLE IF NOT EXISTS cr_sessions (
  message_id TEXT PRIMARY KEY,
  channels   TEXT NOT NULL DEFAULT '[]',
  roles      TEXT NOT NULL DEFAULT '[]',
  mode       TEXT,
  updated_at INTEGER NOT NULL
);

-- /secure lockdown
-- lockdown_state:    サーバーごとの状態。status: idle(通常) / locking(ロック中の処理を進めている) / locked(ロック中) / unlocking(解除の処理を進めている)
--                    bits: ロックで拒否した権限(10進数の文字列。解除時はこの権限だけを元に戻す) / announce: 各チャンネルにお知らせを投稿するか
--                    lease_until: 処理中の目印(cronと操作が同時に同じサーバーを処理しないように。この時刻を過ぎたら別の呼び出しが取れる)
-- lockdown_channels: 対象チャンネルごとの、ロック前の @everyone の権限の上書き(had_ow: 上書きがあったか / prev_allow・prev_deny: 10進数の文字列)
--                    state: pending(未処理) / locked(ロック済み) / restored(元に戻した) / failed(ロックに失敗) / stuck(元に戻せなかった) / gone(チャンネルが消えた) / skipped(ロック前に解除された)
CREATE TABLE IF NOT EXISTS lockdown_state (
  guild_id    TEXT PRIMARY KEY,
  status      TEXT    NOT NULL DEFAULT 'idle',
  bits        TEXT    NOT NULL DEFAULT '0',
  announce    INTEGER NOT NULL DEFAULT 0,
  reason      TEXT,
  actor       TEXT,
  started_at  INTEGER,
  updated_at  INTEGER,
  lease_until INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS lockdown_channels (
  guild_id   TEXT    NOT NULL,
  channel_id TEXT    NOT NULL,
  had_ow     INTEGER NOT NULL,
  prev_allow TEXT    NOT NULL,
  prev_deny  TEXT    NOT NULL,
  state      TEXT    NOT NULL DEFAULT 'pending',
  PRIMARY KEY (guild_id, channel_id)
);

-- /secure honeypot
-- honeypot_posts: ハニーポットのチャンネルごとの、投稿した警告文のメッセージID(更新に使う)と、捕まえた数(カウンター)
CREATE TABLE IF NOT EXISTS honeypot_posts (
  channel_id TEXT PRIMARY KEY,
  guild_id   TEXT    NOT NULL,
  message_id TEXT,
  caught     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_honeypot_posts_guild ON honeypot_posts (guild_id);

-- /warn(警告。設定は /secure panel の警告)
-- warnings: 1件の警告が1行。points は重さ(1〜5点)、link は右クリック(メッセージ)から警告したときの対象メッセージ
--           警告レベル = 取り消されていない(revoked_at IS NULL)、有効期限内(created_at が設定の日数以内)の points の合計
CREATE TABLE IF NOT EXISTS warnings (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id     TEXT    NOT NULL,
  user_id      TEXT    NOT NULL,
  moderator_id TEXT    NOT NULL,
  reason       TEXT    NOT NULL,
  points       INTEGER NOT NULL DEFAULT 1,
  link         TEXT,
  created_at   INTEGER NOT NULL,
  revoked_at   INTEGER,
  revoked_by   TEXT
);
CREATE INDEX IF NOT EXISTS idx_warnings_user ON warnings (guild_id, user_id, created_at);

-- warn_appeals: 警告への異議申し立て(警告1件につき1行。PRIMARY KEY で同じ警告の申し立ては1回だけ)
--   state: open(審査中) / accepted(認めた=警告を取り消し) / rejected(却下)
--   timeout_until: 申し立てのときに解除したタイムアウトの、元の終了時刻(ms。解除しなかったら NULL)。却下したら残りの時間だけタイムアウトし直す
--   role_id: 付けている申し立て中ロール(外したら NULL)。判断がないまま timeout_until を過ぎたら、cron が外す
--   role_retry_at: 申し立て中ロールを外せなかったときの、次に試す時刻(ms。外せないうちは1時間おき。最初に失敗したときだけログに出す)
CREATE TABLE IF NOT EXISTS warn_appeals (
  warning_id    INTEGER PRIMARY KEY,
  guild_id      TEXT    NOT NULL,
  user_id       TEXT    NOT NULL,
  channel_id    TEXT,
  state         TEXT    NOT NULL DEFAULT 'open',
  timeout_until INTEGER,
  role_id       TEXT,
  role_retry_at INTEGER,
  created_at    INTEGER NOT NULL,
  decided_at    INTEGER,
  decided_by    TEXT
);
CREATE INDEX IF NOT EXISTS idx_warn_appeals_user ON warn_appeals (guild_id, user_id, state);
CREATE INDEX IF NOT EXISTS idx_warn_appeals_role ON warn_appeals (role_id, timeout_until);

-- verify_marks: 認証の Web認証(サブ垢対策)の記録。サーバー×ユーザーごとに、種類ごとの HMAC を1行ずつ
--   kind: d(端末ID。ブラウザに保存したランダムなID) / f(ブラウザのフィンガープリント) / i(IPアドレス。IPv6 は先頭 /64)
--   hash: サーバーごとに別の値になる HMAC(シークレット VERIFY_HASH_KEY)。生の値は保存しない / created_at: 最後に記録した時刻(ms。180日で消す)
CREATE TABLE IF NOT EXISTS verify_marks (
  guild_id   TEXT    NOT NULL,
  kind       TEXT    NOT NULL,
  hash       TEXT    NOT NULL,
  user_id    TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (guild_id, kind, hash, user_id)
);
CREATE INDEX IF NOT EXISTS idx_verify_marks_created ON verify_marks (created_at);

-- Anti-Nuke(/secure panel の Anti-Nuke): 不審な管理操作の事件と、その操作の記録(消されたチャンネル・ロールの写しを含む)。30日で消す
-- nuke_incidents: id = Gateway が付けたキー(<サーバー>-<操作した人>-<時刻>) / kind = しきい値を超えた種類 / status = open など / info = ログ表示用の情報(JSON)
--                 log_channel・log_message = ログのメッセージ(続きの操作が届いたら書き換える)
-- restore_status = NULL / running / done(巻き戻し)、restore_by = 始めた人、restore_map = 作り直したロール・チャンネルの古いID → 新しいID、restore_lease = 処理中の目印(migration 013)
-- nuke_actions:   監査ログの1件。data = { kinds, changes, options, snap }(JSON) / restore_state = 巻き戻しの状態
CREATE TABLE IF NOT EXISTS nuke_incidents (
  id          TEXT    PRIMARY KEY,
  guild_id    TEXT    NOT NULL,
  executor    TEXT    NOT NULL,
  kind        TEXT    NOT NULL,
  status      TEXT    NOT NULL DEFAULT 'open',
  info        TEXT    NOT NULL DEFAULT '{}',
  created_at  INTEGER NOT NULL,
  log_channel TEXT,
  log_message TEXT,
  restore_status TEXT,
  restore_by     TEXT,
  restore_map    TEXT,
  restore_lease  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_nuke_incidents_restore ON nuke_incidents (restore_status);
CREATE INDEX IF NOT EXISTS idx_nuke_incidents_guild ON nuke_incidents (guild_id, created_at);
CREATE INDEX IF NOT EXISTS idx_nuke_incidents_created ON nuke_incidents (created_at);

CREATE TABLE IF NOT EXISTS nuke_actions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id   TEXT    NOT NULL,
  guild_id      TEXT    NOT NULL,
  type          INTEGER NOT NULL,
  target        TEXT,
  data          TEXT    NOT NULL,
  at            INTEGER NOT NULL,
  restore_state TEXT
);
CREATE INDEX IF NOT EXISTS idx_nuke_actions_incident ON nuke_actions (incident_id);

-- Anti-Nuke の隔離: 隔離中の人。隔離を解くまで残す(解くと消す)
-- roles = 隔離で外したロール(JSON配列) / bot_role = bot を隔離したとき、その bot のロールの { id, permissions }(元に戻す用) / incident_id = 隔離した事件
CREATE TABLE IF NOT EXISTS nuke_quarantine (
  guild_id    TEXT    NOT NULL,
  user_id     TEXT    NOT NULL,
  incident_id TEXT    NOT NULL,
  roles       TEXT    NOT NULL DEFAULT '[]',
  bot_role    TEXT,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (guild_id, user_id)
);

-- 投票(/poll)
-- polls:      投票1件(ID は投票のメッセージID)。options は選択肢の JSON 配列 [{ k: 照合用のキー, l: 表示, a: リアクションAPI用, t: 文 }]
--             results = live(集計中も表示)/ hidden(締め切りまで隠す)/ reactions(リアクションの数だけ)
--             voter_role = 投票できるロール(NULL で全員)/ notify = 締め切ったときのメンション(u<ID> か r<ID>)/ strip = 選択肢以外のリアクションを外す
--             status = open / closed、dirty = 集計の表示を書き直す必要がある(毎分の cron がまとめて書き直す)
--             締め切りから30日たつと、投票ごと消す(メッセージの結果の表示は残る)
-- poll_votes: 票1つ(1人が選んだ選択肢1つ)。at(Gateway が受け取った時刻 ms)の大きいものが新しい(最後に付けた n 個だけ残す。同じ時刻なら seq の大きいもの)
--             active = 1 で票、0 で外した記録(届く順番が入れ替わっても、外したあとに古い「付けた」で票が戻らないようにする)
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
  at      INTEGER NOT NULL DEFAULT 0,
  active  INTEGER NOT NULL DEFAULT 1,
  UNIQUE (poll_id, user_id, emoji)
);
CREATE INDEX IF NOT EXISTS idx_poll_votes_poll ON poll_votes (poll_id, emoji);

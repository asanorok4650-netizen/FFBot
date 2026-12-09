-- Anti-Nuke(/secure panel の Anti-Nuke): 不審な管理操作の事件と、その操作の記録(消されたチャンネル・ロールの写しを含む)。30日で消す
-- nuke_incidents: id = Gateway が付けたキー(<サーバー>-<操作した人>-<時刻>) / kind = しきい値を超えた種類 / status = open など / info = ログ表示用の情報(JSON)
--                 log_channel・log_message = ログのメッセージ(続きの操作が届いたら書き換える)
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
  log_message TEXT
);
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

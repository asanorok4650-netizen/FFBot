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

-- /secure lockdown: ロックダウンの状態と、チャンネルごとのロック前の権限(解除時に元に戻すため)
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

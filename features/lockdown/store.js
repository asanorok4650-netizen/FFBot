// ロックダウンの状態(D1)。テーブルの定義は schema.sql / migrations/005-lockdown.sql
const LEASE_MS = 60_000;

export async function getState(env, gid) {
  const r = await env.DB.prepare("SELECT * FROM lockdown_state WHERE guild_id = ?").bind(gid).first();
  return r ?? { guild_id: gid, status: "idle", bits: "0", announce: 0, reason: null, actor: null, started_at: null, updated_at: null, lease_until: 0 };
}

// 状態ごとのチャンネル数 { pending, locked, restored, failed, gone, skipped }
export async function counts(env, gid) {
  const { results } = await env.DB.prepare("SELECT state, COUNT(*) AS n FROM lockdown_channels WHERE guild_id = ? GROUP BY state").bind(gid).all();
  return Object.fromEntries(results.map((r) => [r.state, r.n]));
}

// ロックを始める。通常(idle)のときだけ始められる(すでにロック中・処理中なら false)
// rows = [{ id, hadOw, allow, deny }](ロック前の @everyone の上書き)
export async function beginLock(env, gid, { bits, announce, reason, actor, rows }) {
  const now = Date.now();
  const r = await env.DB.prepare(
    `INSERT INTO lockdown_state (guild_id, status, bits, announce, reason, actor, started_at, updated_at, lease_until)
     VALUES (?1, 'locking', ?2, ?3, ?4, ?5, ?6, ?6, 0)
     ON CONFLICT (guild_id) DO UPDATE SET status = 'locking', bits = ?2, announce = ?3, reason = ?4, actor = ?5, started_at = ?6, updated_at = ?6, lease_until = 0
     WHERE lockdown_state.status = 'idle'`
  )
    .bind(gid, String(bits), announce ? 1 : 0, reason, actor, now)
    .run();
  if (r.meta.changes !== 1) return false;
  const ins = env.DB.prepare("INSERT INTO lockdown_channels (guild_id, channel_id, had_ow, prev_allow, prev_deny, state) VALUES (?, ?, ?, ?, ?, 'pending')");
  await env.DB.batch([
    env.DB.prepare("DELETE FROM lockdown_channels WHERE guild_id = ?").bind(gid),
    ...rows.map((x) => ins.bind(gid, x.id, x.hadOw ? 1 : 0, String(x.allow), String(x.deny))),
  ]);
  return true;
}

// 解除を始める。ロック中・ロックの処理中のときだけ。まだロックしていないチャンネルは skipped にする
export async function beginUnlock(env, gid, actor) {
  const now = Date.now();
  const r = await env.DB.prepare("UPDATE lockdown_state SET status = 'unlocking', actor = ?2, updated_at = ?3 WHERE guild_id = ?1 AND status IN ('locking', 'locked')")
    .bind(gid, actor, now)
    .run();
  if (r.meta.changes !== 1) return false;
  await env.DB.prepare("UPDATE lockdown_channels SET state = 'skipped' WHERE guild_id = ? AND state = 'pending'").bind(gid).run();
  return true;
}

// 処理中の目印を取る(取れたら、そのときの状態を返す)。同じサーバーを同時に2か所で処理しない
export async function acquire(env, gid) {
  const now = Date.now();
  const r = await env.DB.prepare("UPDATE lockdown_state SET lease_until = ?2 WHERE guild_id = ?1 AND status IN ('locking', 'unlocking') AND lease_until < ?3")
    .bind(gid, now + LEASE_MS, now)
    .run();
  return r.meta.changes === 1 ? getState(env, gid) : null;
}
export const release = (env, gid) => env.DB.prepare("UPDATE lockdown_state SET lease_until = 0, updated_at = ? WHERE guild_id = ?").bind(Date.now(), gid).run();

// 処理するチャンネル(ロック中なら pending、解除中なら locked)
export async function nextRows(env, gid, state, limit) {
  const { results } = await env.DB.prepare("SELECT channel_id, had_ow, prev_allow, prev_deny FROM lockdown_channels WHERE guild_id = ? AND state = ? LIMIT ?")
    .bind(gid, state, limit)
    .all();
  return results;
}

// チャンネルの状態をまとめて書く updates = [[channelId, state], ...]
export async function markRows(env, gid, updates) {
  if (!updates.length) return;
  const st = env.DB.prepare("UPDATE lockdown_channels SET state = ? WHERE guild_id = ? AND channel_id = ?");
  await env.DB.batch(updates.map(([id, s]) => st.bind(s, gid, id)));
}

// 残りのチャンネルをまとめて from → to にする(チャンネル一覧が取れず、続けても進まないときに打ち切る)
export const abortRows = (env, gid, from, to) =>
  env.DB.prepare("UPDATE lockdown_channels SET state = ? WHERE guild_id = ? AND state = ?").bind(to, gid, from).run();

// 残りがなければ完了にする(ロック → locked、解除 → idle)。完了にしたら true
export async function finishIfDone(env, gid, status) {
  const rest = await env.DB.prepare("SELECT COUNT(*) AS n FROM lockdown_channels WHERE guild_id = ? AND state = ?")
    .bind(gid, status === "locking" ? "pending" : "locked")
    .first();
  if (rest.n > 0) return false;
  const r = await env.DB.prepare("UPDATE lockdown_state SET status = ?3, updated_at = ?4 WHERE guild_id = ?1 AND status = ?2")
    .bind(gid, status, status === "locking" ? "locked" : "idle", Date.now())
    .run();
  return r.meta.changes === 1;
}

// ロック・解除の処理が残っているサーバー(cronで続きを進める)
export async function activeGuilds(env) {
  const { results } = await env.DB.prepare("SELECT guild_id FROM lockdown_state WHERE status IN ('locking', 'unlocking')").all();
  return results.map((r) => r.guild_id);
}

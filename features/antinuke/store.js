// Anti-Nuke の記録(D1)。事件(しきい値を超えたとき)があったときだけ書く。30日で消す
//   nuke_incidents … 事件1件(id は Gateway が付けたキー。同じ事件が2回届いても1件)。info は表示用の情報(JSON)
//   nuke_actions   … 事件の操作1件ずつ(監査ログの内容と、消されたものの写し)。restore_state は巻き戻しで使う
//   nuke_quarantine … 隔離中の人(外したロール・bot のロールの元の権限)。隔離を解くまで残す
import { MAX_ACTIONS } from "./rules.js"; // 1件の事件で保存する操作の上限(Gateway と共有)

// 事件を作る。すでにあれば false
export async function createIncident(env, inc) {
  const r = await env.DB.prepare(
    "INSERT OR IGNORE INTO nuke_incidents (id, guild_id, executor, kind, status, info, created_at) VALUES (?, ?, ?, ?, 'open', ?, ?)"
  )
    .bind(inc.id, inc.guildId, inc.executor, inc.kind, JSON.stringify(inc.info ?? {}), inc.createdAt)
    .run();
  return (r.meta?.changes ?? 0) > 0;
}

export async function getIncident(env, id) {
  const row = await env.DB.prepare("SELECT * FROM nuke_incidents WHERE id = ?").bind(id).first();
  if (!row) return null;
  let info = {};
  try {
    info = JSON.parse(row.info || "{}");
  } catch {}
  return { ...row, info };
}

export const setInfo = (env, id, info) => env.DB.prepare("UPDATE nuke_incidents SET info = ? WHERE id = ?").bind(JSON.stringify(info), id).run();

export const setLogMessage = (env, id, channel, message) =>
  env.DB.prepare("UPDATE nuke_incidents SET log_channel = ?, log_message = ? WHERE id = ?").bind(channel, message, id).run();

export const deleteIncident = (env, id) =>
  env.DB.batch([env.DB.prepare("DELETE FROM nuke_actions WHERE incident_id = ?").bind(id), env.DB.prepare("DELETE FROM nuke_incidents WHERE id = ?").bind(id)]);

// 操作を足す(上限まで)。足した件数を返す。have: すでに保存してある件数(作ったばかりの事件なら 0。分からなければ数える)
export async function addActions(env, incidentId, gid, actions, have = null) {
  const n = have ?? (await env.DB.prepare("SELECT COUNT(*) AS n FROM nuke_actions WHERE incident_id = ?").bind(incidentId).first()).n;
  const list = (actions ?? []).slice(0, Math.max(0, MAX_ACTIONS - n));
  if (!list.length) return 0;
  const stmt = env.DB.prepare("INSERT INTO nuke_actions (incident_id, guild_id, type, target, data, at) VALUES (?, ?, ?, ?, ?, ?)");
  await env.DB.batch(
    list.map((a) => stmt.bind(incidentId, gid, Number(a.type) || 0, a.target ?? null, JSON.stringify({ kinds: a.kinds ?? [], changes: a.changes ?? [], options: a.options ?? null, snap: a.snap ?? null }), Number(a.at) || Date.now()))
  );
  return list.length;
}

export async function listActions(env, incidentId) {
  const { results } = await env.DB.prepare("SELECT * FROM nuke_actions WHERE incident_id = ? ORDER BY at, id").bind(incidentId).all();
  return results.map((r) => {
    let d = {};
    try {
      d = JSON.parse(r.data || "{}");
    } catch {}
    return { id: r.id, type: r.type, target: r.target, at: r.at, restore: r.restore_state, ...d };
  });
}

// 古い事件を消す
export async function purgeIncidents(env, before) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM nuke_actions WHERE incident_id IN (SELECT id FROM nuke_incidents WHERE created_at < ? AND restore_status IS NOT 'running')").bind(before),
    env.DB.prepare("DELETE FROM nuke_incidents WHERE created_at < ? AND restore_status IS NOT 'running'").bind(before),
  ]);
}

export const setInfoStatus = (env, id, info, status) =>
  env.DB.prepare("UPDATE nuke_incidents SET info = ?, status = ? WHERE id = ?").bind(JSON.stringify(info), status, id).run();

// ---------- 隔離 ----------
const parse = (s, d) => {
  try {
    return JSON.parse(s);
  } catch {
    return d;
  }
};

export async function getQuarantine(env, gid, uid) {
  const r = await env.DB.prepare("SELECT * FROM nuke_quarantine WHERE guild_id = ? AND user_id = ?").bind(gid, uid).first();
  return r ? { ...r, roles: parse(r.roles, []), bot_role: parse(r.bot_role, null) } : null;
}

// 隔離を記録する。すでに隔離中なら、外したロールは前のものと合わせる(元に戻すときに全部戻せるように)。bot のロールの元の権限は最初のものを残す
export async function saveQuarantine(env, q) {
  const prev = await getQuarantine(env, q.guildId, q.userId);
  const roles = [...new Set([...(prev?.roles ?? []), ...(q.roles ?? [])])];
  const botRole = prev?.bot_role ?? q.botRole ?? null;
  await env.DB.prepare(
    "INSERT OR REPLACE INTO nuke_quarantine (guild_id, user_id, incident_id, roles, bot_role, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  )
    .bind(q.guildId, q.userId, prev?.incident_id ?? q.incidentId, JSON.stringify(roles), botRole ? JSON.stringify(botRole) : null, prev?.created_at ?? Date.now())
    .run();
}

export const deleteQuarantine = (env, gid, uid) => env.DB.prepare("DELETE FROM nuke_quarantine WHERE guild_id = ? AND user_id = ?").bind(gid, uid).run();

// { [サーバー]: [隔離中の人] }(Gateway に渡す)
export async function quarantinedByGuild(env) {
  const { results } = await env.DB.prepare("SELECT guild_id, user_id FROM nuke_quarantine").all();
  const out = {};
  for (const r of results) (out[r.guild_id] ??= []).push(r.user_id);
  return out;
}

// ---------- 巻き戻し ----------
const LEASE_MS = 60_000;

// 巻き戻しを始める(まだ始めていなければ)。始められたら true
export async function startRestore(env, id, by) {
  const r = await env.DB.prepare("UPDATE nuke_incidents SET restore_status = 'running', restore_by = ?, restore_lease = 0 WHERE id = ? AND restore_status IS NULL").bind(by, id).run();
  return (r.meta?.changes ?? 0) > 0;
}

// 処理中の目印を取る。取れたら事件を返す(同じ事件を同時に2か所で処理しない)
export async function acquireRestore(env, id) {
  const now = Date.now();
  const r = await env.DB.prepare("UPDATE nuke_incidents SET restore_lease = ? WHERE id = ? AND restore_status = 'running' AND restore_lease < ?").bind(now + LEASE_MS, id, now).run();
  return (r.meta?.changes ?? 0) > 0 ? getIncident(env, id) : null;
}

export const releaseRestore = (env, id, done) =>
  env.DB.prepare("UPDATE nuke_incidents SET restore_lease = 0, restore_status = CASE WHEN ? THEN 'done' ELSE restore_status END WHERE id = ?").bind(done ? 1 : 0, id).run();

export const setActionState = (env, id, state) => env.DB.prepare("UPDATE nuke_actions SET restore_state = ? WHERE id = ?").bind(String(state).slice(0, 300), id).run();
export const saveRestoreMap = (env, id, map) => env.DB.prepare("UPDATE nuke_incidents SET restore_map = ? WHERE id = ?").bind(JSON.stringify(map), id).run();

// 巻き戻し中の事件(古い順)
export async function runningRestores(env, limit = 5) {
  const { results } = await env.DB.prepare("SELECT id, created_at FROM nuke_incidents WHERE restore_status = 'running' ORDER BY created_at LIMIT ?").bind(limit).all();
  return results;
}

export async function quarantinedSet(env, gid) {
  const { results } = await env.DB.prepare("SELECT user_id FROM nuke_quarantine WHERE guild_id = ?").bind(gid).all();
  return new Set(results.map((r) => r.user_id));
}

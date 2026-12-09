// Anti-Nuke の記録(D1)。事件(しきい値を超えたとき)があったときだけ書く。30日で消す
//   nuke_incidents … 事件1件(id は Gateway が付けたキー。同じ事件が2回届いても1件)。info は表示用の情報(JSON)
//   nuke_actions   … 事件の操作1件ずつ(監査ログの内容と、消されたものの写し)。restore_state は巻き戻しで使う
export const MAX_ACTIONS = 300; // 1件の事件で保存する操作の上限(D1 の書き込みを抑える)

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

// 操作を足す(上限まで)。足した件数を返す
export async function addActions(env, incidentId, gid, actions) {
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM nuke_actions WHERE incident_id = ?").bind(incidentId).first();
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
    env.DB.prepare("DELETE FROM nuke_actions WHERE incident_id IN (SELECT id FROM nuke_incidents WHERE created_at < ?)").bind(before),
    env.DB.prepare("DELETE FROM nuke_incidents WHERE created_at < ?").bind(before),
  ]);
}

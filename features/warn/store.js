// 警告の記録(D1 warnings。schema.sql / migrations/007-warn.sql)
// 警告レベル = 取り消されていない、有効期限内(created_at >= since)の points の合計。期限は設定の日数から毎回計算する(期限を変えると過去の警告にも効く)

const ACTIVE = "revoked_at IS NULL AND created_at >= ?";

// 警告を1件記録し、記録後のレベルと一緒に返す { id, level }。記録と合計を1回のバッチ(トランザクション)で行う
export async function addWarning(env, w, since) {
  const [ins, sum] = await env.DB.batch([
    env.DB.prepare("INSERT INTO warnings (guild_id, user_id, moderator_id, reason, points, link, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id").bind(
      w.guildId,
      w.userId,
      w.moderatorId,
      w.reason,
      w.points,
      w.link ?? null,
      w.createdAt
    ),
    env.DB.prepare(`SELECT COALESCE(SUM(points), 0) AS level FROM warnings WHERE guild_id = ? AND user_id = ? AND ${ACTIVE}`).bind(w.guildId, w.userId, since),
  ]);
  return { id: ins.results[0].id, level: sum.results[0].level };
}

export async function levelOf(env, gid, uid, since) {
  const r = await env.DB.prepare(`SELECT COALESCE(SUM(points), 0) AS level FROM warnings WHERE guild_id = ? AND user_id = ? AND ${ACTIVE}`).bind(gid, uid, since).first();
  return r?.level ?? 0;
}

export const getWarning = (env, gid, id) => env.DB.prepare("SELECT * FROM warnings WHERE guild_id = ? AND id = ?").bind(gid, id).first();

// 取り消す(まだ取り消していないものだけ)。取り消した件数を返す
export async function revokeWarnings(env, gid, ids, by, now = Date.now()) {
  if (!ids.length) return 0;
  const r = await env.DB.prepare(`UPDATE warnings SET revoked_at = ?, revoked_by = ? WHERE guild_id = ? AND revoked_at IS NULL AND id IN (${ids.map(() => "?").join(",")})`)
    .bind(now, by, gid, ...ids)
    .run();
  return r.meta.changes ?? 0;
}

// 有効な警告があるメンバーの一覧(レベルの高い順)。{ rows: [{ user_id, level, count, last }], total }
export async function warnedUsers(env, gid, since, { limit = 20, offset = 0 } = {}) {
  const [rows, total] = await env.DB.batch([
    env.DB.prepare(
      `SELECT user_id, SUM(points) AS level, COUNT(*) AS count, MAX(created_at) AS last FROM warnings WHERE guild_id = ? AND ${ACTIVE} GROUP BY user_id ORDER BY level DESC, last DESC LIMIT ? OFFSET ?`
    ).bind(gid, since, limit, offset),
    env.DB.prepare(`SELECT COUNT(DISTINCT user_id) AS n FROM warnings WHERE guild_id = ? AND ${ACTIVE}`).bind(gid, since),
  ]);
  return { rows: rows.results, total: total.results[0]?.n ?? 0 };
}

// 1人分の履歴(新しい順。取り消し・期限切れも含む)
export async function historyOf(env, gid, uid, limit = 15) {
  const { results } = await env.DB.prepare("SELECT * FROM warnings WHERE guild_id = ? AND user_id = ? ORDER BY id DESC LIMIT ?").bind(gid, uid, limit).all();
  return results;
}

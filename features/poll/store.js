// 投票(/poll)の D1(polls・poll_votes。schema.sql の説明を参照)
export const RETENTION_DAYS = 30; // 締め切りから、投票と票を消すまでの日数

const toPoll = (r) => (r ? { ...r, options: JSON.parse(r.options || "[]") } : null);

export async function getPoll(env, mid) {
  return toPoll(await env.DB.prepare("SELECT * FROM polls WHERE message_id = ?").bind(mid).first());
}

export async function insertPoll(env, p) {
  await env.DB.prepare(
    "INSERT INTO polls (message_id, guild_id, channel_id, creator, question, description, options, max_choices, closes_at, results, voter_role, notify, strip, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)"
  )
    .bind(p.message_id, p.guild_id, p.channel_id, p.creator, p.question, p.description || null, JSON.stringify(p.options), p.max_choices, p.closes_at, p.results, p.voter_role, p.notify, p.strip ? 1 : 0, Date.now())
    .run();
}

export const setOptions = (env, mid, options) => env.DB.prepare("UPDATE polls SET options = ?, dirty = 1 WHERE message_id = ?").bind(JSON.stringify(options), mid).run();
export const setDeadline = (env, mid, closesAt) => env.DB.prepare("UPDATE polls SET closes_at = ? WHERE message_id = ?").bind(closesAt, mid).run();
export const clearDirty = (env, mid) => env.DB.prepare("UPDATE polls SET dirty = 0 WHERE message_id = ?").bind(mid).run();

// 締め切る。締め切れたら true(cron とボタンが同時に締め切っても、1回だけ true になる)
export async function claimClose(env, mid) {
  const r = await env.DB.prepare("UPDATE polls SET status = 'closed', closed_at = ?, dirty = 0 WHERE message_id = ? AND status = 'open'").bind(Date.now(), mid).run();
  return r.meta.changes > 0;
}
export async function reopen(env, mid, closesAt) {
  const r = await env.DB.prepare("UPDATE polls SET status = 'open', closes_at = ?, closed_at = NULL WHERE message_id = ? AND status = 'closed'").bind(closesAt, mid).run();
  return r.meta.changes > 0;
}

export const deletePoll = (env, mid) =>
  env.DB.batch([env.DB.prepare("DELETE FROM poll_votes WHERE poll_id = ?").bind(mid), env.DB.prepare("DELETE FROM polls WHERE message_id = ?").bind(mid)]);

// Gateway にリアクションを転送してもらう、受付中の投票のメッセージID
export async function openPollIds(env) {
  const { results } = await env.DB.prepare("SELECT message_id FROM polls WHERE status = 'open'").all();
  return results.map((r) => r.message_id);
}

// 毎分の cron で扱う投票: 締め切りを過ぎたもの・集計の表示を書き直すもの
export async function duePolls(env, now, limit) {
  const { results } = await env.DB.prepare("SELECT * FROM polls WHERE status = 'open' AND (dirty = 1 OR (closes_at IS NOT NULL AND closes_at <= ?)) LIMIT ?").bind(now, limit).all();
  return results.map(toPoll);
}

// ---------- 票 ----------
// 票を足し、その人の票のうち新しい max 件だけを残す。外した票の絵文字(キー)の配列を返す(1回のまとめた書き込みなので、素早く続けて押されても崩れない)
// 集計を表示する投票なら、書き直しの印(dirty)も付ける
export async function addVote(env, mid, uid, key, max) {
  const [, removed] = await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO poll_votes (poll_id, user_id, emoji) VALUES (?, ?, ?)").bind(mid, uid, key),
    env.DB.prepare(
      "DELETE FROM poll_votes WHERE poll_id = ? AND user_id = ? AND seq NOT IN (SELECT seq FROM poll_votes WHERE poll_id = ? AND user_id = ? ORDER BY seq DESC LIMIT ?) RETURNING emoji"
    ).bind(mid, uid, mid, uid, max),
    env.DB.prepare("UPDATE polls SET dirty = 1 WHERE message_id = ? AND results = 'live' AND dirty = 0").bind(mid),
  ]);
  return (removed.results ?? []).map((r) => r.emoji);
}

// 票を取り消す(リアクションを外したとき)。消えたら true
export async function removeVote(env, mid, uid, key) {
  const r = await env.DB.prepare("DELETE FROM poll_votes WHERE poll_id = ? AND user_id = ? AND emoji = ?").bind(mid, uid, key).run();
  if (!r.meta.changes) return false;
  await env.DB.prepare("UPDATE polls SET dirty = 1 WHERE message_id = ? AND results = 'live' AND dirty = 0").bind(mid).run();
  return true;
}

// 選択肢を消したとき、その選択肢の票を消す
export const removeVotesOf = (env, mid, keys) => env.DB.batch(keys.map((k) => env.DB.prepare("DELETE FROM poll_votes WHERE poll_id = ? AND emoji = ?").bind(mid, k)));

// 集計: { counts: { キー: 票数 }, voters: 投票した人数 }
export async function tally(env, mid) {
  const [byEmoji, people] = await env.DB.batch([
    env.DB.prepare("SELECT emoji, COUNT(*) AS n FROM poll_votes WHERE poll_id = ? GROUP BY emoji").bind(mid),
    env.DB.prepare("SELECT COUNT(DISTINCT user_id) AS n FROM poll_votes WHERE poll_id = ?").bind(mid),
  ]);
  return { counts: Object.fromEntries((byEmoji.results ?? []).map((r) => [r.emoji, r.n])), voters: people.results?.[0]?.n ?? 0 };
}

// 締め切りから RETENTION_DAYS 日たった投票と票を消す。消した数を返す
export async function purgeOld(env, now) {
  const cutoff = now - RETENTION_DAYS * 86_400_000;
  const { results } = await env.DB.prepare("SELECT message_id FROM polls WHERE status = 'closed' AND closed_at < ? LIMIT 50").bind(cutoff).all();
  if (!results.length) return 0;
  await env.DB.batch(results.flatMap((r) => [env.DB.prepare("DELETE FROM poll_votes WHERE poll_id = ?").bind(r.message_id), env.DB.prepare("DELETE FROM polls WHERE message_id = ?").bind(r.message_id)]));
  return results.length;
}

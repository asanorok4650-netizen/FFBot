// ハニーポットの警告文とカウンター(D1: honeypot_posts。migrations/006-honeypot.sql)
// 同時に何人も引っかかっても数え漏れないよう、カウンターは D1 の UPDATE で1つずつ増やす

// { [チャンネルID]: { message_id, caught } }。テーブルがない(マイグレーション未適用)ときは null
export async function getPosts(env, gid) {
  try {
    const { results } = await env.DB.prepare("SELECT channel_id, message_id, caught FROM honeypot_posts WHERE guild_id = ?").bind(gid).all();
    return Object.fromEntries(results.map((r) => [r.channel_id, { message_id: r.message_id, caught: r.caught }]));
  } catch (e) {
    console.error(`honeypot: honeypot_posts を読めませんでした(${e.message})`);
    return null;
  }
}

// 投稿した警告文のメッセージIDを覚える(捕まえた数はそのまま)
export async function setPost(env, gid, channelId, messageId) {
  await env.DB.prepare(
    "INSERT INTO honeypot_posts (channel_id, guild_id, message_id) VALUES (?, ?, ?) ON CONFLICT(channel_id) DO UPDATE SET guild_id = excluded.guild_id, message_id = excluded.message_id"
  )
    .bind(channelId, gid, messageId)
    .run();
}

// 捕まえた数を1増やして、{ caught, message_id } を返す
export async function addCaught(env, gid, channelId) {
  return env.DB.prepare(
    "INSERT INTO honeypot_posts (channel_id, guild_id, caught) VALUES (?, ?, 1) ON CONFLICT(channel_id) DO UPDATE SET caught = caught + 1 RETURNING caught, message_id"
  )
    .bind(channelId, gid)
    .first();
}

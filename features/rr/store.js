// 保存先(D1: ffbot)。テーブルの定義は schema.sql
//   rr_panels   = リアクションロールを割り当てたメッセージ(テーブル名は旧名のまま。メッセージIDごとの登録)
//   rr_bindings = メッセージ×絵文字ごとの割り当て { 付与するロール, 外すロール }(ロールIDのJSON配列)
//   rr_groups   = 排他ロールグループ(サーバー内で、ロール1つにつき1グループ)
//   rr_lock     = 同じ人のリアクションを1件ずつ処理するための目印
//   rr_sessions = /rr panel の選択中の内容(パネルのメッセージIDごと)

const list = (s) => {
  try {
    const a = JSON.parse(s);
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
};
const toBinding = (r) => r && { key: r.emoji_key, label: r.emoji_label, add: list(r.add_roles), remove: list(r.remove_roles) };

// ---- 登録メッセージ・割り当て ----
export const getPanel = (env, mid) =>
  env.DB.prepare("SELECT message_id, guild_id, channel_id FROM rr_panels WHERE message_id = ?").bind(mid).first();

export const upsertPanel = (env, gid, cid, mid) =>
  env.DB.prepare("INSERT OR IGNORE INTO rr_panels (message_id, guild_id, channel_id) VALUES (?, ?, ?)").bind(mid, gid, cid).run();

// Gatewayが転送前の絞り込みに使う、リアクションロールを割り当てたメッセージのID一覧
export async function panelMessageIds(env) {
  const { results } = await env.DB.prepare("SELECT message_id FROM rr_panels").all();
  return results.map((r) => r.message_id);
}

export async function getBinding(env, mid, key) {
  return toBinding(
    await env.DB.prepare("SELECT emoji_key, emoji_label, add_roles, remove_roles FROM rr_bindings WHERE message_id = ?1 AND emoji_key = ?2")
      .bind(mid, key)
      .first()
  );
}

export async function bindingsOf(env, mid) {
  const { results } = await env.DB.prepare("SELECT emoji_key, emoji_label, add_roles, remove_roles FROM rr_bindings WHERE message_id = ? ORDER BY rowid")
    .bind(mid)
    .all();
  return results.map(toBinding);
}

// b = { key, label, add, remove }。同じ絵文字は上書き
export const upsertBinding = (env, mid, b) =>
  env.DB.prepare(
    `INSERT INTO rr_bindings (message_id, emoji_key, emoji_label, add_roles, remove_roles) VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT (message_id, emoji_key) DO UPDATE SET emoji_label = excluded.emoji_label, add_roles = excluded.add_roles, remove_roles = excluded.remove_roles`
  )
    .bind(mid, b.key, b.label, JSON.stringify(b.add), JSON.stringify(b.remove))
    .run();

// 割り当てを1つ消す。メッセージの割り当てが空になったら、メッセージの登録も消す
export const removeBinding = (env, mid, key) =>
  env.DB.batch([
    env.DB.prepare("DELETE FROM rr_bindings WHERE message_id = ?1 AND emoji_key = ?2").bind(mid, key),
    env.DB.prepare("DELETE FROM rr_panels WHERE message_id = ?1 AND NOT EXISTS (SELECT 1 FROM rr_bindings WHERE message_id = ?1)").bind(mid),
  ]);

export const clearPanel = (env, mid) =>
  env.DB.batch([
    env.DB.prepare("DELETE FROM rr_bindings WHERE message_id = ?").bind(mid),
    env.DB.prepare("DELETE FROM rr_panels WHERE message_id = ?").bind(mid),
  ]);

// サーバー内の登録メッセージ [{ messageId, channelId, bindings: [{ key, label, add, remove }] }]
export async function panelsOf(env, gid) {
  const { results } = await env.DB.prepare(
    `SELECT p.message_id, p.channel_id, b.emoji_key, b.emoji_label, b.add_roles, b.remove_roles
     FROM rr_panels p JOIN rr_bindings b ON b.message_id = p.message_id
     WHERE p.guild_id = ? ORDER BY p.message_id, b.rowid`
  )
    .bind(gid)
    .all();
  const byMsg = new Map();
  for (const r of results) {
    if (!byMsg.has(r.message_id)) byMsg.set(r.message_id, { messageId: r.message_id, channelId: r.channel_id, bindings: [] });
    byMsg.get(r.message_id).bindings.push(toBinding(r));
  }
  return [...byMsg.values()];
}

// ---- 排他ロールグループ ----
// そのサーバーの { ロールID → グループ名 }
export async function groupsOf(env, gid) {
  const { results } = await env.DB.prepare("SELECT role_id, group_name FROM rr_groups WHERE guild_id = ?").bind(gid).all();
  return new Map(results.map((r) => [r.role_id, r.group_name]));
}

// グループのロールを、指定したロールだけにする(別のグループにいたロールはこちらへ移動)。まとめて1回で書き換える
export const setGroupExact = (env, gid, name, roleIds) =>
  env.DB.batch([
    env.DB.prepare("DELETE FROM rr_groups WHERE guild_id = ?1 AND group_name = ?2").bind(gid, name),
    ...roleIds.map((rid) =>
      env.DB.prepare(
        "INSERT INTO rr_groups (guild_id, role_id, group_name) VALUES (?1, ?2, ?3) ON CONFLICT (guild_id, role_id) DO UPDATE SET group_name = excluded.group_name"
      ).bind(gid, rid, name)
    ),
  ]);

export const deleteGroup = (env, gid, name) =>
  env.DB.prepare("DELETE FROM rr_groups WHERE guild_id = ?1 AND group_name = ?2").bind(gid, name).run();

// ---- パネルの選択中の内容 ----
// セレクトメニューの操作では、変えたメニューの値だけが届くので、他の選択はここから復元する
const DAY = 24 * 60 * 60 * 1000;
const COLS = {
  view: "view",
  target: "target",
  targetChannel: "target_channel",
  emojiKey: "emoji_key",
  emojiLabel: "emoji_label",
  add: "add_roles",
  remove: "remove_roles",
  groupName: "group_name",
  groupRoles: "group_roles",
};
const ARRAYS = new Set(["add", "remove", "groupRoles"]);

export async function getSession(env, mid) {
  const r = mid ? await env.DB.prepare("SELECT * FROM rr_sessions WHERE message_id = ?").bind(mid).first() : null;
  return {
    view: r?.view ?? "main",
    target: r?.target ?? null,
    targetChannel: r?.target_channel ?? null,
    emojiKey: r?.emoji_key ?? null,
    emojiLabel: r?.emoji_label ?? null,
    add: list(r?.add_roles),
    remove: list(r?.remove_roles),
    groupName: r?.group_name ?? null,
    groupRoles: list(r?.group_roles),
  };
}

// 変えた項目だけを書く(ほぼ同時に別のメニューを操作しても、お互いの選択を消さない)。古い行はついでに消す
export async function patchSession(env, mid, patch) {
  const keys = Object.keys(patch).filter((k) => k in COLS);
  if (!mid || !keys.length) return;
  const now = Date.now();
  const cols = keys.map((k) => COLS[k]);
  const vals = keys.map((k) => (ARRAYS.has(k) ? JSON.stringify(patch[k] ?? []) : (patch[k] ?? null)));
  const sql =
    `INSERT INTO rr_sessions (message_id, ${cols.join(", ")}, updated_at) VALUES (?, ${cols.map(() => "?").join(", ")}, ?) ` +
    `ON CONFLICT (message_id) DO UPDATE SET ${cols.map((c) => `${c} = excluded.${c}`).join(", ")}, updated_at = excluded.updated_at`;
  await env.DB.batch([env.DB.prepare(sql).bind(mid, ...vals, now), env.DB.prepare("DELETE FROM rr_sessions WHERE updated_at < ?").bind(now - DAY)]);
}

// ---- 同じ人の処理を1件ずつにする目印 ----
// 取れた(=自分の番)ときだけ true。取れなければ待って取り直し、合計 maxWaitMs 待っても駄目なら false。
// 待つ間隔は 100ms から倍々に延ばして 1秒で止める(連打のときに D1 へ書き込む回数を減らす。150msおきだと最大40回、これだと最大10回ほど)。
// 落ちても詰まらないよう、取ってから leaseMs たったものは別の呼び出しが取り直せる
export async function acquireLock(env, key, { leaseMs = 15_000, maxWaitMs = 6_000 } = {}) {
  let waited = 0;
  for (let wait = 100; ; wait = Math.min(wait * 2, 1_000)) {
    const now = Date.now();
    const r = await env.DB.prepare(
      "INSERT INTO rr_lock (lock_key, until) VALUES (?1, ?2) ON CONFLICT (lock_key) DO UPDATE SET until = ?2 WHERE until < ?3"
    )
      .bind(key, now + leaseMs, now)
      .run();
    if (r.meta.changes === 1) return true;
    if (waited >= maxWaitMs) return false;
    await new Promise((res) => setTimeout(res, wait));
    waited += wait;
  }
}

export const releaseLock = (env, key) => env.DB.prepare("DELETE FROM rr_lock WHERE lock_key = ?").bind(key).run();

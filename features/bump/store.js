// 保存先
//   KV  "cfg"        = { [guildId]: { channelId, roleId, boards? } }   ← /bump panel で書き換わる設定(書き込みが少ないのでKVのまま)
//   D1  bump_state   = サーバー×ボードごとの1行 { phase, last_seen, bumped_at, claimed_at }   ← bump検知・通知の状態(schema.sql)
// 状態をD1に置くのは、Gateway・cron・backfillが同時に動いても「最初の1回」を原子的に決めるため。
// KVは読み書きが原子的でなく結果整合なので、1回のbumpに感謝メッセージが2回送られることがあった。
import { BOARDS } from "./boards.js";

const loadJson = async (env, key) => JSON.parse((await env.KV.get(key)) || "{}");

export const loadCfg = (env) => loadJson(env, "cfg");
export const saveCfg = (env, v) => env.KV.put("cfg", JSON.stringify(v));

const toState = (r) => ({ phase: r.phase, lastSeen: r.last_seen, bumpedAt: r.bumped_at ?? undefined });

// 全サーバー分の状態 { [guildId]: { [boardKey]: { phase, lastSeen, bumpedAt? } } }
export async function loadState(env) {
  const { results } = await env.DB.prepare("SELECT guild_id, board, phase, last_seen, bumped_at FROM bump_state").all();
  const st = {};
  for (const r of results) (st[r.guild_id] ??= {})[r.board] = toState(r);
  return st;
}

// 1サーバー分の状態 { [boardKey]: { phase, lastSeen, bumpedAt? } }
export async function loadGuildState(env, gid) {
  const { results } = await env.DB.prepare("SELECT board, phase, last_seen, bumped_at FROM bump_state WHERE guild_id = ?").bind(gid).all();
  return Object.fromEntries(results.map((r) => [r.board, toState(r)]));
}

// 行がなければ作る(あれば何もしない)。lastSeen は「この時刻より後のbumpだけ拾う」基準
export const ensureRow = (env, gid, board, lastSeen) =>
  env.DB.prepare("INSERT OR IGNORE INTO bump_state (guild_id, board, phase, last_seen) VALUES (?, ?, 'watching', ?)")
    .bind(gid, board, lastSeen)
    .run();

// 「監視中 → 待機」を原子的に行う。行を書き換えた(=そのbumpを最初に処理した)ときだけ true。
// 同じbumpをGateway(CREATE/UPDATE)とcronが同時に処理しても、true になるのは1回だけ。
// 行がなければ待機の行を作る(Gatewayが先に見つけた、設定直後のbump)。1回のクエリで済むよう UPSERT にしている
export async function claimBump(env, gid, board, t) {
  const r = await env.DB.prepare(
    `INSERT INTO bump_state (guild_id, board, phase, last_seen, bumped_at) VALUES (?2, ?3, 'cooldown', ?1, ?1)
     ON CONFLICT (guild_id, board) DO UPDATE SET phase = 'cooldown', bumped_at = excluded.bumped_at, last_seen = excluded.last_seen
     WHERE bump_state.phase = 'watching' AND bump_state.last_seen < excluded.last_seen`
  )
    .bind(t, gid, board)
    .run();
  return r.meta.changes === 1;
}

// 通知の送信権を原子的に取る(待機 → 送信中)。取れた(=自分が送る番)ときだけ true。
// 送信中のまま呼び出しが落ちても詰まらないよう、取ってから leaseMs たった「送信中」は別の呼び出しが取り直せる
export async function claimNotify(env, gid, board, bumpedAt, now, leaseMs) {
  const r = await env.DB.prepare(
    "UPDATE bump_state SET phase = 'notifying', claimed_at = ?1 WHERE guild_id = ?2 AND board = ?3 AND bumped_at = ?4 AND (phase = 'cooldown' OR (phase = 'notifying' AND claimed_at < ?1 - ?5))"
  )
    .bind(now, gid, board, bumpedAt, leaseMs)
    .run();
  return r.meta.changes === 1;
}

// 待機・送信中 → 監視中。同じbump(bumpedAt)のときだけ戻す(新しいbumpの待機を潰さない)
export const finishCooldown = (env, gid, board, bumpedAt) =>
  env.DB.prepare("UPDATE bump_state SET phase = 'watching' WHERE guild_id = ? AND board = ? AND phase IN ('cooldown', 'notifying') AND bumped_at = ?")
    .bind(gid, board, bumpedAt)
    .run();

// backfill用: 過去のbump時刻 t で待機を予約する。すでに同じかより新しいbumpで予約済み(送信中を含む)なら何もせず false
export async function scheduleCooldown(env, gid, board, t) {
  const r = await env.DB.prepare(
    `INSERT INTO bump_state (guild_id, board, phase, last_seen, bumped_at) VALUES (?1, ?2, 'cooldown', ?3, ?3)
     ON CONFLICT (guild_id, board) DO UPDATE SET phase = 'cooldown', bumped_at = excluded.bumped_at, last_seen = MAX(last_seen, excluded.last_seen)
     WHERE NOT (phase IN ('cooldown', 'notifying') AND bumped_at >= excluded.bumped_at)`
  )
    .bind(gid, board, t)
    .run();
  return r.meta.changes > 0;
}

// サーバーの状態を全部消す(/bump panel の停止、設定が消えたサーバーの掃除)
export const deleteGuild = (env, gid) => env.DB.prepare("DELETE FROM bump_state WHERE guild_id = ?").bind(gid).run();

// 指定した掲示板の状態を消す(/bump panel で対象から外したとき)
export const deleteBoards = (env, gid, keys) =>
  env.DB.batch(keys.map((k) => env.DB.prepare("DELETE FROM bump_state WHERE guild_id = ? AND board = ?").bind(gid, k)));

// そのサーバーで有効なボード(boards 未指定なら全部)
export const boardsOf = (c) => {
  const keys = c.boards ?? BOARDS.map((b) => b.key);
  return BOARDS.filter((b) => keys.includes(b.key));
};

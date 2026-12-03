// KV の構造
//   "cfg"   = { [guildId]: { channelId, roleId, boards? } }   ← /bump setup などで書き換わる設定
//   "state" = { [guildId]: { [boardKey]: { phase, lastSeen, bumpedAt? } } }   ← cronが書き換える状態
// 設定と状態を別キーにしているのは、cronと/bump setupが同時に動いても互いの書き込みを潰さないため
import { BOARDS } from "./boards.js";

const load = async (env, key) => JSON.parse((await env.KV.get(key)) || "{}");

export const loadCfg = (env) => load(env, "cfg");
export const loadState = (env) => load(env, "state");
export const saveCfg = (env, v) => env.KV.put("cfg", JSON.stringify(v));
export const saveState = (env, v) => env.KV.put("state", JSON.stringify(v));

// state は1キーにまとめているので、読み込んでから時間があくと他の書き込みを潰してしまう。
// 保存の直前に読み直して、自分が変えた部分だけを重ねる。
// patch: { [guildId]: そのサーバーの状態 | null(削除) }
export async function patchState(env, patch) {
  const st = await loadState(env);
  for (const [gid, gs] of Object.entries(patch)) {
    if (gs === null) delete st[gid];
    else st[gid] = gs;
  }
  await saveState(env, st);
}

// 1サーバー分の状態を最新の state から読み直して、fn で書き換えて保存する
export async function updateGuildState(env, gid, fn) {
  const st = await loadState(env);
  fn((st[gid] ??= {}));
  await saveState(env, st);
}

// そのサーバーで有効なボード(boards 未指定なら全部)
export const boardsOf = (c) => {
  const keys = c.boards ?? BOARDS.map((b) => b.key);
  return BOARDS.filter((b) => keys.includes(b.key));
};

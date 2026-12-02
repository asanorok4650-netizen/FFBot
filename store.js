// KV の構造
//   "cfg"   = { [guildId]: { channelId, roleId, boards? } }   ← /setup などで書き換わる設定
//   "state" = { [guildId]: { [boardKey]: { phase, lastSeen, bumpedAt? } } }   ← cronが書き換える状態
// 設定と状態を別キーにしているのは、cronと/setupが同時に動いても互いの書き込みを潰さないため
import { BOARDS } from "./boards.js";

const load = async (env, key) => JSON.parse((await env.KV.get(key)) || "{}");

export const loadCfg = (env) => load(env, "cfg");
export const loadState = (env) => load(env, "state");
export const saveCfg = (env, v) => env.KV.put("cfg", JSON.stringify(v));
export const saveState = (env, v) => env.KV.put("state", JSON.stringify(v));

// そのサーバーで有効なボード(boards 未指定なら全部)
export const boardsOf = (c) => {
  const keys = c.boards ?? BOARDS.map((b) => b.key);
  return BOARDS.filter((b) => keys.includes(b.key));
};

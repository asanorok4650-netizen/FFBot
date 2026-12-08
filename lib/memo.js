// 1回の処理(例: /secure panel の一覧の表示)の中で、同じ読み込みを1回にまとめる
// once(関数, env, ...引数) … 同じ関数・同じ引数の2回目からは、1回目の結果(Promise)を返す。KVの読み込みやDiscord APIの取得の重複を減らす
// 使い方: const once = memo(); await once(loadTc, env, gid)。まとめなくてよい呼び出し元には direct を渡す
import { dc } from "./discord.js";

export function memo() {
  const cache = new Map();
  return (fn, env, ...args) => {
    let byArgs = cache.get(fn);
    if (!byArgs) cache.set(fn, (byArgs = new Map()));
    const key = args.join("\u0000");
    if (!byArgs.has(key)) byArgs.set(key, fn(env, ...args));
    return byArgs.get(key);
  };
}

// まとめずにそのまま呼ぶ(once を渡さなかったときの既定)
export const direct = (fn, env, ...args) => fn(env, ...args);

// Discord APIのGETを、結果の中身ごと返す { ok, status, data }(Response の本文は1回しか読めないので、once でまとめるときはこちらを使う)
export async function getJson(env, path) {
  const r = await dc(env, path);
  return { ok: r.ok, status: r.status, data: r.ok ? await r.json() : null };
}

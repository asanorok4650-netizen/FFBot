// Join Gate と Anti-Join Raid が Gateway に渡す設定の一覧(KV)
// KV: joingate:guilds = { [サーバーID]: { g?: Join Gate の設定, r?: Anti-Join Raid の設定 } }(どちらかがオンのサーバーだけ。/internal/targets で1回読むだけで済むよう1キーにまとめる)
// /internal/targets には joingate(features/joingate/index.js)の名前で載る。2つのモジュールの設定を1つにまとめるため、ここに分けて置く(循環 import を避ける)
const INDEX_KEY = "joingate:guilds";

export async function joinIndex(env) {
  try {
    const o = JSON.parse((await env.KV.get(INDEX_KEY)) || "{}");
    return o && typeof o === "object" ? o : {};
  } catch {
    return {};
  }
}

// part("g" か "r")を value(null で消す)にする。変わったら書いて true を返す(呼び出し元が Gateway に取り直しを頼む)
export async function syncJoinIndex(env, gid, part, value) {
  const idx = await joinIndex(env);
  const cur = idx[gid] ?? {};
  if (JSON.stringify(cur[part] ?? null) === JSON.stringify(value ?? null)) return false;
  const next = { ...cur };
  if (value) next[part] = value;
  else delete next[part];
  if (Object.keys(next).length) idx[gid] = next;
  else delete idx[gid];
  await env.KV.put(INDEX_KEY, JSON.stringify(idx));
  return true;
}

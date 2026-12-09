// Web認証の記録(D1 verify_marks。schema.sql / migrations/010-verify-web.sql)
// 端末ID(d)・フィンガープリント(f)・IP(i)は、サーバーごとに別の値になる HMAC(シークレット VERIFY_HASH_KEY)にしてから保存する。
// 生の値は保存しない。同じ値でもサーバーが違えばハッシュが違うので、別のサーバーの記録とは結びつかない
const enc = new TextEncoder();
let keyCache = null;

// HMAC の鍵(VERIFY_HASH_KEY が未設定なら null。Web認証は使えない)
const keyOf = (env) => {
  if (!env.VERIFY_HASH_KEY) return null;
  if (keyCache?.secret !== env.VERIFY_HASH_KEY) {
    keyCache = { secret: env.VERIFY_HASH_KEY, key: crypto.subtle.importKey("raw", enc.encode(env.VERIFY_HASH_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]) };
  }
  return keyCache.key;
};
export const hashReady = (env) => Boolean(env.VERIFY_HASH_KEY);

// 32文字の16進数(128ビット)
export async function markHash(env, gid, kind, value) {
  const b = new Uint8Array(await crypto.subtle.sign("HMAC", await keyOf(env), enc.encode(`${gid}:${kind}:${value}`)));
  return [...b.slice(0, 16)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// 同じサーバーの、ほかのユーザーの一致する記録 [{ kind, user_id }]。hashes = { d, f, i }(ないものは null)
export async function findMatches(env, gid, uid, hashes) {
  const { results } = await env.DB.prepare(
    "SELECT kind, user_id FROM verify_marks WHERE guild_id = ?1 AND user_id <> ?2 AND ((kind = 'd' AND hash = ?3) OR (kind = 'f' AND hash = ?4) OR (kind = 'i' AND hash = ?5)) LIMIT 50"
  )
    .bind(gid, uid, hashes.d ?? "", hashes.f ?? "", hashes.i ?? "")
    .all();
  return results;
}

// 記録する(同じものがあれば時刻だけ新しくする)
export async function saveMarks(env, gid, uid, hashes) {
  const now = Date.now();
  const st = env.DB.prepare(
    "INSERT INTO verify_marks (guild_id, kind, hash, user_id, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (guild_id, kind, hash, user_id) DO UPDATE SET created_at = excluded.created_at"
  );
  const rows = Object.entries(hashes).filter(([, h]) => h);
  if (rows.length) await env.DB.batch(rows.map(([kind, h]) => st.bind(gid, kind, h, uid, now)));
}

// 古い記録を消す
export const purgeMarks = (env, before) => env.DB.prepare("DELETE FROM verify_marks WHERE created_at < ?").bind(before).run();

// この人のフィンガープリントの記録があるか(警告時の自動再認証で、Web認証を通ったことがあるかを見る。reverify.js)
export async function hasPrint(env, gid, uid) {
  return Boolean(await env.DB.prepare("SELECT 1 FROM verify_marks WHERE guild_id = ?1 AND kind = 'f' AND user_id = ?2 LIMIT 1").bind(gid, uid).first());
}

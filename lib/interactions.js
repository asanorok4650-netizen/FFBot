// Discord Interactions の署名検証とレスポンス用ヘルパー
const hex = (s) => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));

let cached;

// Workers は環境によって Ed25519 の名前が違うので、標準名 → NODE-ED25519 の順で試す
async function importKey(publicKey) {
  const raw = hex(publicKey);
  try {
    const alg = { name: "Ed25519" };
    return { key: await crypto.subtle.importKey("raw", raw, alg, false, ["verify"]), alg };
  } catch {
    const alg = { name: "NODE-ED25519", namedCurve: "NODE-ED25519" };
    return { key: await crypto.subtle.importKey("raw", raw, alg, false, ["verify"]), alg };
  }
}

export async function verifySignature(req, body, publicKey) {
  const sig = req.headers.get("x-signature-ed25519");
  const ts = req.headers.get("x-signature-timestamp");
  if (!sig || !ts || !publicKey) return false;
  try {
    const { key, alg } = (cached ??= await importKey(publicKey));
    return await crypto.subtle.verify(alg, key, hex(sig), new TextEncoder().encode(ts + body));
  } catch {
    return false;
  }
}

export const json = (o) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });

// 本人にだけ見えるメッセージ(メンションは飛ばさない)
export const reply = (content) =>
  json({ type: 4, data: { content, flags: 64, allowed_mentions: { parse: [] } } });

// 「サーバーの管理」権限(MANAGE_GUILD = 1<<5)を持っているか
export const canManage = (i) => (BigInt(i.member?.permissions ?? 0) & 0x20n) !== 0n;

// 「管理者」権限(ADMINISTRATOR = 1<<3)を持っているか(/secure 用)
export const isAdmin = (i) => (BigInt(i.member?.permissions ?? 0) & 0x8n) !== 0n;

// 確認コード・問題の署名。答えを保存せずに、custom_id に入れた署名と照合する(verify の認証、lockdown の確認画面)
// 署名の鍵は DISCORD_TOKEN から作る(トークンそのものは外に出ない)。purpose ごとに鍵を分ける
const enc = new TextEncoder();
const keys = new Map();
const keyOf = (env, purpose) => {
  if (!keys.has(purpose)) {
    keys.set(purpose, crypto.subtle.importKey("raw", enc.encode(`ffbot-${purpose}:${env.DISCORD_TOKEN}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]));
  }
  return keys.get(purpose);
};

// 24文字の16進数(96ビット)。custom_id(100文字まで)に入れる
export async function sign(env, purpose, text) {
  const b = new Uint8Array(await crypto.subtle.sign("HMAC", await keyOf(env, purpose), enc.encode(text)));
  return [...b.slice(0, 12)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export const rand = (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n;

// 見間違えやすい文字(I, O, 0, 1)を使わないコード
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const randomCode = (n) => Array.from({ length: n }, () => CODE_CHARS[rand(CODE_CHARS.length)]).join("");

// 入力の揺れ(大文字・小文字、空白)をそろえる
export const normalize = (s) => String(s ?? "").trim().toUpperCase().replace(/\s+/g, "");

// 期限(ms)を短い文字列にする / 戻す
export const expOf = (ms) => (Date.now() + ms).toString(36);
export const expired = (exp) => !exp || !(parseInt(exp, 36) > Date.now());

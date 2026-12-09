// /secure の共通設定(KV)。モジュールごとの設定は、それぞれの機能が持つ(チケットは ticket:cfg:<guild>)
//   secure:cfg:<guild> = { logChannelId }  … セキュリティログの送信先
import { send } from "../../lib/discord.js";

const key = (gid) => `secure:cfg:${gid}`;

export async function loadSecure(env, gid) {
  try {
    return { logChannelId: null, ...JSON.parse((await env.KV.get(key(gid))) || "{}") };
  } catch {
    return { logChannelId: null };
  }
}
export const saveSecure = (env, gid, cfg) => env.KV.put(key(gid), JSON.stringify(cfg));

// セキュリティログに埋め込みを1つ送る。未設定なら何もしない。失敗しても呼び出し元の処理は止めない
// skipChannel … 同じチャンネルに別の記録を送り済みのときは送らない / components … ボタンなど(認証の承認待ち)
// 送れたら true(未設定・失敗は false)
export async function secureLog(env, gid, embed, { skipChannel, components } = {}) {
  try {
    const { logChannelId } = await loadSecure(env, gid);
    if (!logChannelId || logChannelId === skipChannel) return false;
    const r = await send(env, logChannelId, { embeds: [{ ...embed, timestamp: new Date().toISOString() }], ...(components ? { components } : {}), allowed_mentions: { parse: [] } });
    if (!r.ok) console.warn(`secure: guild ${gid} のセキュリティログを送れませんでした (${r.status})`);
    return r.ok;
  } catch (e) {
    console.error(`secure: guild ${gid}: ${e.message}`);
    return false;
  }
}

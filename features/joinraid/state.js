// Anti-Join Raid の「対応中」の状態(KV)
// KV: joinraid:active:<guild> = { at: 始まり(ms), until: 終わり(ms), did: 行った対応, log: { c: チャンネル, m: メッセージ } | null }
//     期限(expirationTtl)を終わりの時刻にするので、終わりの処理(cron)はいらない。招待の一時停止も Discord 側で同じ時刻に切れる
// 参加者のIDは保存しない(ログのメッセージに追記するだけ)
import { dc } from "../../lib/discord.js";

const activeKey = (gid) => `joinraid:active:${gid}`;

export async function loadActive(env, gid) {
  try {
    const a = JSON.parse((await env.KV.get(activeKey(gid))) || "null");
    return a && a.until > Date.now() ? a : null;
  } catch {
    return null;
  }
}

export const saveActive = (env, gid, a) => env.KV.put(activeKey(gid), JSON.stringify(a), { expirationTtl: Math.max(60, Math.ceil((a.until - Date.now()) / 1000)) });
export const clearActive = (env, gid) => env.KV.delete(activeKey(gid));

// 認証パネルを止めているか(features/verify の認証ボタン・Web認証から呼ぶ。KV を1回読む)
export async function verifyPaused(env, gid) {
  const a = await loadActive(env, gid);
  return Boolean(a?.did?.includes("verify"));
}
export const VERIFY_PAUSED_TEXT = "現在、大量参加(レイド)への対策のため、認証を一時停止しています。しばらくしてから、もう一度お試しください。";

// 招待の一時停止(until: ms。null で解除)。DM の一時停止の設定は変えないよう、いまの値を読んでから送る(Discord APIは2回)
// 成功なら null、失敗なら HTTPステータス
export async function setInvitesPaused(env, gid, until, audit) {
  const gr = await dc(env, `/guilds/${gid}`);
  if (!gr.ok) return gr.status;
  const cur = (await gr.json()).incidents_data ?? {};
  let next = until ? new Date(until).toISOString() : null;
  // すでにもっと長く止めているなら、短くしない
  if (until && cur.invites_disabled_until && Date.parse(cur.invites_disabled_until) > until) next = cur.invites_disabled_until;
  const r = await dc(env, `/guilds/${gid}/incident-actions`, {
    method: "PUT",
    headers: { "X-Audit-Log-Reason": encodeURIComponent(audit.slice(0, 400)) },
    body: JSON.stringify({ invites_disabled_until: next, dms_disabled_until: cur.dms_disabled_until ?? null }),
  });
  return r.ok ? null : r.status;
}

// 認証の共通処理: 認証できるかの確認と、ロールの付与・解除。Discord のボタン(index.js)と Web認証(web.js)の両方から使う
import { dc } from "../../lib/discord.js";
import { isReady } from "./config.js";

const DAY = 24 * 60 * 60_000;
const createdAt = (id) => Number((BigInt(id) >> 22n) + 1420070400000n);

// 認証できないときは理由の文、できるなら null。member = { user: { id }, roles }(インタラクションの member、または GET /guilds/{id}/members/{user})
// 認証済みか: 認証後のロールをすべて持ち、未認証ロールを持たない
export function isVerified(roles, cfg) {
  const has = new Set(roles ?? []);
  return cfg.verifiedRoles.every((r) => has.has(r)) && !(cfg.unverifiedRole && has.has(cfg.unverifiedRole));
}

export function precheck(member, cfg) {
  if (!isReady(cfg)) return "認証の設定がまだ終わっていません。管理者に連絡してください。";
  if (isVerified(member.roles, cfg)) return "すでに認証済みです。";
  if (cfg.minAgeDays > 0) {
    const age = Date.now() - createdAt(member.user.id);
    if (age < cfg.minAgeDays * DAY) {
      return `アカウントを作成してから${cfg.minAgeDays}日以上たつと認証できます(あと約${Math.ceil((cfg.minAgeDays * DAY - age) / DAY)}日)。`;
    }
  }
  return null;
}

// ---------- ロールの付与・解除 ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function setRole(env, gid, uid, rid, method, reason) {
  for (let n = 0; n < 3; n++) {
    const r = await dc(env, `/guilds/${gid}/members/${uid}/roles/${rid}`, { method, headers: { "X-Audit-Log-Reason": encodeURIComponent(reason) } });
    if (r.status !== 429) return r.ok;
    const wait = (await r.json().catch(() => ({}))).retry_after ?? 1;
    await sleep(Math.min(wait, 5) * 1000);
  }
  return false;
}

// 認証用ロールを付与して、未認証ロールを外す。roles は今持っているロール(要るものだけ送る)。すべて成功したら true
export async function applyRoles(env, gid, uid, roles, cfg, reason = "認証") {
  const has = new Set(roles ?? []);
  const add = cfg.verifiedRoles.filter((r) => !has.has(r));
  const remove = cfg.unverifiedRole && has.has(cfg.unverifiedRole) ? [cfg.unverifiedRole] : [];
  const results = await Promise.all([
    ...add.map((r) => setRole(env, gid, uid, r, "PUT", reason)),
    ...remove.map((r) => setRole(env, gid, uid, r, "DELETE", reason)),
  ]);
  return results.every(Boolean);
}

export const ROLE_FAIL_LOG = (uid) => ({
  title: "⚠️ 認証のロール変更に失敗",
  description: `<@${uid}>: botの「ロールの管理」権限と、botのロールが付与・解除するロールより上にあるか確認してください。`,
  color: 0xed4245,
});
export const ROLE_FAIL_TEXT = "⚠️ ロールを変更できませんでした。管理者に連絡してください(botの権限・ロールの位置の問題です)。";

// applyRoles の逆(再認証させるとき。reverify.js): 持っている認証用ロールを外して、未認証ロールを付ける
// 戻り値: { removed: 外せたロール, failed: 変更できなかったロール, added: 未認証ロールを付けたか }
export async function revokeRoles(env, gid, uid, roles, cfg, reason) {
  const has = new Set(roles ?? []);
  const remove = cfg.verifiedRoles.filter((r) => has.has(r));
  const add = cfg.unverifiedRole && !has.has(cfg.unverifiedRole) ? [cfg.unverifiedRole] : [];
  const [rm, ad] = await Promise.all([
    Promise.all(remove.map((r) => setRole(env, gid, uid, r, "DELETE", reason))),
    Promise.all(add.map((r) => setRole(env, gid, uid, r, "PUT", reason))),
  ]);
  return {
    removed: remove.filter((_, n) => rm[n]),
    failed: [...remove.filter((_, n) => !rm[n]), ...add.filter((_, n) => !ad[n])],
    added: add.length > 0 && ad[0],
  };
}

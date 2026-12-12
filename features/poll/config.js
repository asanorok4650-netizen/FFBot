// 投票(/poll)のサーバーごとの設定(KV)
// KV: poll:cfg:<guild> = { who: 作れる人, roles: 作れるロール }。設定は /poll settings(「サーバーの管理」を持つ人だけ)
import { canManage } from "../../lib/interactions.js";

export const WHO = {
  everyone: "誰でも",
  roles: "指定したロールを持つ人(と「サーバーの管理」を持つ人)",
  staff: "「サーバーの管理」を持つ人だけ",
};
export const MAX_ROLES = 10;
export const DEFAULTS = { who: "everyone", roles: [] };

const cfgKey = (gid) => `poll:cfg:${gid}`;

export async function loadPc(env, gid) {
  let s = {};
  try {
    s = JSON.parse((await env.KV.get(cfgKey(gid))) || "{}");
  } catch {}
  const cfg = { ...DEFAULTS, ...s };
  if (!WHO[cfg.who]) cfg.who = "everyone";
  return cfg;
}
export const savePc = (env, gid, cfg) => env.KV.put(cfgKey(gid), JSON.stringify(cfg));

// この人が投票を作れるか
export function canCreate(i, cfg) {
  if (cfg.who === "everyone" || canManage(i)) return true;
  if (cfg.who === "roles") return (i.member?.roles ?? []).some((r) => cfg.roles.includes(r));
  return false;
}

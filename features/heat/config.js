// 荒らし対策(Heat)の設定(KV)
// KV: heat:cfg:<guild> = 設定
//     heat:guilds      = { [サーバーID]: Gateway に渡す判定用の設定(compile) }(オンのサーバーだけ。/internal/targets で1回読むだけで済むよう1キーにまとめる)
import { ACTIONS as HP_ACTIONS } from "../honeypot/config.js";
import { PRESETS, resolve, baseOf } from "./score.js";

export const MAX_BLACKLIST = 100;
export const MAX_EXEMPT_ROLES = 10;
export const MAX_EXEMPT_CHANNELS = 25;

// 処罰の選択肢(ハニーポットと同じ値。「処分しない」だけ、Heat 向けの言い方にする)
export const ACTIONS = HP_ACTIONS.map((a) => (a.kind === "delete" ? { ...a, label: "処罰しない(投稿の削除と記録だけ)" } : a));
export const actionOf = (v) => ACTIONS.find((a) => a.value === v) ?? ACTIONS.find((a) => a.value === "timeout:600");

export const DEFAULTS = {
  enabled: false,
  preset: "normal", // 強さ(score.js PRESETS)
  custom: {}, // 高度な設定で変えた値(プリセットとの差分だけ)
  action: "timeout:600",
  exemptRoles: [], // 見ないロール(管理者・「サーバーの管理」を持つ人・オーナー・botは常に除外)
  exemptChannels: [], // 見ないチャンネル
  blacklist: [], // 禁止の語・URL(小文字で保存)
  allowOwnInvite: true, // このサーバーの招待リンクは広告として数えない
  logChannelId: null, // 処罰・レポートの送り先(未設定ならセキュリティログ)
};

const cfgKey = (gid) => `heat:cfg:${gid}`;
const INDEX_KEY = "heat:guilds";

export async function loadHeat(env, gid) {
  let s = {};
  try {
    s = JSON.parse((await env.KV.get(cfgKey(gid))) || "{}");
  } catch {}
  const cfg = { ...DEFAULTS, ...s };
  if (!PRESETS[cfg.preset]) cfg.preset = "normal";
  return cfg;
}

// 判定に使う最終値(プリセット + 差分)
export const valuesOf = (cfg) => resolve(cfg.preset, cfg.custom);
export const isCustom = (cfg) => Object.keys(cfg.custom ?? {}).length > 0;

// Gateway に渡す形(名前を短くして /internal/targets を小さくする)
export function compile(cfg) {
  return { v: valuesOf(cfg), xr: cfg.exemptRoles, xc: cfg.exemptChannels, bl: cfg.blacklist, oi: cfg.allowOwnInvite };
}

export async function heatIndex(env) {
  try {
    const o = JSON.parse((await env.KV.get(INDEX_KEY)) || "{}");
    return o && typeof o === "object" ? o : {};
  } catch {
    return {};
  }
}

// 保存する。Gateway に渡す内容が変わったら一覧も更新して true を返す(Gateway に取り直しを頼むため)
export async function saveHeat(env, gid, cfg) {
  await env.KV.put(cfgKey(gid), JSON.stringify(cfg));
  const idx = await heatIndex(env);
  const before = JSON.stringify(idx[gid] ?? null);
  const next = cfg.enabled ? compile(cfg) : null;
  if (before === JSON.stringify(next)) return false;
  if (next) idx[gid] = next;
  else delete idx[gid];
  await env.KV.put(INDEX_KEY, JSON.stringify(idx));
  return true;
}

// 高度な設定の差分を作り直す(プリセットと同じ値は持たない)
export function diffCustom(preset, values) {
  const base = baseOf(preset);
  const out = {};
  for (const [k, v] of Object.entries(values)) if (k in base && v !== base[k]) out[k] = v;
  return out;
}

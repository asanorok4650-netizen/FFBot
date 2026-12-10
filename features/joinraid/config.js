// Anti-Join Raid の設定(KV)
// KV: joinraid:cfg:<guild> = 設定。Gateway に渡す形は features/joingate/targets.js の joingate:guilds の r
import { RAID_PRESETS } from "../joingate/rules.js";
import { syncJoinIndex } from "../joingate/targets.js";

// レイドを検知したときの対応(ログは常に送る)。複数選べる
export const RESPONSES = [
  { value: "invites", label: "招待を一時停止", description: "サーバーの招待リンクを使えなくする(Discord の「招待を一時停止」。botに「サーバーの管理」が必要)" },
  { value: "verify", label: "認証パネルを一時停止", description: "認証パネルのボタン・Web認証で認証できなくする(/secure panel の認証)" },
];
export const responseOf = (v) => RESPONSES.find((r) => r.value === v);

// 対応を続ける時間(招待の一時停止は Discord の上限が24時間)
export const DURATIONS = [
  { min: 30, label: "30分" },
  { min: 60, label: "1時間" },
  { min: 180, label: "3時間" },
  { min: 360, label: "6時間" },
  { min: 1440, label: "24時間" },
];
export const durationLabel = (min) => DURATIONS.find((d) => d.min === min)?.label ?? `${min}分`;

export const DEFAULTS = {
  enabled: false,
  preset: "normal", // 強さ(rules.js RAID_PRESETS)
  spike: true, // ふだんの参加と比べる(3σ法。rules.js spikeOf)
  responses: [], // 対応(RESPONSES)。既定はログだけ
  durationMin: 60,
  logChannelId: null, // ログの送り先(未設定ならセキュリティログ)
};

const cfgKey = (gid) => `joinraid:cfg:${gid}`;

export async function loadJr(env, gid) {
  let s = {};
  try {
    s = JSON.parse((await env.KV.get(cfgKey(gid))) || "{}");
  } catch {}
  const cfg = { ...DEFAULTS, ...s };
  if (!RAID_PRESETS[cfg.preset]) cfg.preset = "normal";
  cfg.responses = cfg.responses.filter(responseOf);
  if (!DURATIONS.some((d) => d.min === cfg.durationMin)) cfg.durationMin = DEFAULTS.durationMin;
  return cfg;
}

// 保存する。Gateway に渡す形は { p: 強さ, s: ふだんと比べるか }。渡す内容が変わったら true
export async function saveJr(env, gid, cfg) {
  await env.KV.put(cfgKey(gid), JSON.stringify(cfg));
  return syncJoinIndex(env, gid, "r", cfg.enabled ? { p: cfg.preset, s: cfg.spike } : null);
}

// Join Gate の設定(KV)
// KV: joingate:cfg:<guild> = 設定。Gateway に渡す形は targets.js の joingate:guilds の g
import { CHECKS, DEFAULT_CHECKS, DEFAULT_AGE_DAYS, normalize } from "./rules.js";
import { syncJoinIndex } from "./targets.js";

export const MAX_WORDS = 50;
export const AGE_RANGE = [1, 365];

// 当てはまった人への対応。既定はログだけ
export const ACTIONS = [
  { value: "log", label: "ログだけ", kind: "log" },
  { value: "timeout:3600", label: "タイムアウト 1時間", kind: "timeout", sec: 3600 },
  { value: "timeout:86400", label: "タイムアウト 1日", kind: "timeout", sec: 86400 },
  { value: "kick", label: "キック", kind: "kick" },
];
export const actionOf = (v) => ACTIONS.find((a) => a.value === v) ?? ACTIONS[0];

export const DEFAULTS = {
  enabled: false,
  checks: DEFAULT_CHECKS, // 確認する条件(rules.js CHECKS)
  ageDays: DEFAULT_AGE_DAYS, // 作成から何日未満を「新しい」とするか
  words: [], // 名前の禁止の語(normalize 済み)
  action: "log",
  logChannelId: null, // ログの送り先(未設定ならセキュリティログ)
};

const cfgKey = (gid) => `joingate:cfg:${gid}`;

export async function loadJg(env, gid) {
  let s = {};
  try {
    s = JSON.parse((await env.KV.get(cfgKey(gid))) || "{}");
  } catch {}
  const cfg = { ...DEFAULTS, ...s };
  cfg.checks = cfg.checks.filter((c) => CHECKS[c]);
  return cfg;
}

// Gateway に渡す形(gateway/joins.js・rules.js gateFailures): { c: 条件, a: 日数, w: 禁止の語 }
export const compile = (cfg) => ({ c: cfg.checks, a: cfg.ageDays, w: cfg.words.map(normalize).filter(Boolean) });

// 保存する。Gateway に渡す内容が変わったら true(呼び出し元が Gateway に取り直しを頼む)
export async function saveJg(env, gid, cfg) {
  await env.KV.put(cfgKey(gid), JSON.stringify(cfg));
  return syncJoinIndex(env, gid, "g", cfg.enabled && cfg.checks.length ? compile(cfg) : null);
}

// Anti-Nuke の設定(KV)
// KV: antinuke:cfg:<guild> = 設定
//     antinuke:guilds      = { [サーバーID]: Gateway に渡す監視の設定(compile) }(オンのサーバーだけ。/internal/targets で1回読むだけで済むよう1キーにまとめる)
import { KINDS, DEFAULT_WINDOW, DEFAULT_QKINDS } from "./rules.js";

export const MAX_TRUSTED = 10;
export const WINDOW_RANGE = [10, 600]; // 秒
export const COUNT_RANGE = [1, 100];

export const DEFAULTS = {
  enabled: false,
  trusted: [], // 信頼するユーザー・bot(数えない。この設定とログのボタンを操作できる。変えられるのはオーナーだけ)
  off: [], // 監視しない種類
  counts: {}, // 種類ごとの件数(既定 KINDS[].count と違うものだけ)
  window: DEFAULT_WINDOW, // 秒
  logChannelId: null, // 事件の送り先(未設定ならセキュリティログ)
  ownerDm: true, // 事件のたびにオーナーへ DM
  qkinds: DEFAULT_QKINDS, // 隔離する種類(ほかはログだけ。隔離の解除は常に隔離)
  qRoleId: null, // 隔離ロール(権限なし。全チャンネルで発言などを拒否)
  timeoutSec: 86_400, // 隔離した人のタイムアウト(0 でしない。bot はタイムアウトしない)
};

// 隔離のタイムアウトの選択肢(Discord の上限は28日)
export const TIMEOUTS = [
  { sec: 0, label: "しない(ロールを外すだけ)" },
  { sec: 3600, label: "1時間" },
  { sec: 86_400, label: "1日" },
  { sec: 7 * 86_400, label: "7日" },
  { sec: 28 * 86_400, label: "28日" },
];
export const timeoutLabel = (sec) => TIMEOUTS.find((t) => t.sec === sec)?.label ?? `${sec}秒`;

const cfgKey = (gid) => `antinuke:cfg:${gid}`;
const INDEX_KEY = "antinuke:guilds";

export async function loadAn(env, gid) {
  let s = {};
  try {
    s = JSON.parse((await env.KV.get(cfgKey(gid))) || "{}");
  } catch {}
  return { ...DEFAULTS, ...s };
}

// 種類ごとの件数(既定 + 変更)。監視しない種類は 0
export function countsOf(cfg) {
  const out = {};
  for (const [k, d] of Object.entries(KINDS)) out[k] = cfg.off.includes(k) ? 0 : (cfg.counts[k] ?? d.count);
  return out;
}

// Gateway に渡す形(gateway/antinuke.js): { t: 信頼するユーザー, k: { 種類: 件数 }, w: 秒, qr: 隔離ロール }
// 隔離中の人(q)は D1 にあるので、/internal/targets で返すときに足す(index.js)
export function compile(cfg) {
  return { t: cfg.trusted, k: countsOf(cfg), w: cfg.window, qr: cfg.qRoleId };
}

export async function anIndex(env) {
  try {
    const o = JSON.parse((await env.KV.get(INDEX_KEY)) || "{}");
    return o && typeof o === "object" ? o : {};
  } catch {
    return {};
  }
}

// 保存する。Gateway に渡す内容が変わったら一覧も更新して true を返す(Gateway に取り直しを頼むため)
export async function saveAn(env, gid, cfg) {
  await env.KV.put(cfgKey(gid), JSON.stringify(cfg));
  const idx = await anIndex(env);
  const next = cfg.enabled ? compile(cfg) : null;
  if (JSON.stringify(idx[gid] ?? null) === JSON.stringify(next)) return false;
  if (next) idx[gid] = next;
  else delete idx[gid];
  await env.KV.put(INDEX_KEY, JSON.stringify(idx));
  return true;
}

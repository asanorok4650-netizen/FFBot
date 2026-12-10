// ハニーポットの設定(KV)
// KV: honeypot:cfg:<guild> = 設定
//     honeypot:channels    = { [チャンネルID]: サーバーID }(Gatewayが転送前の絞り込みに使う。KV.list を使わずに済むよう1キーにまとめる)
//     honeypot:decoy       = 偽装(decoy.js)をするチャンネルの一覧。毎分の cron がこれだけを読む(設定を変えたときだけ書く)
// 警告文のメッセージIDと捕まえた数は D1(store.js)
import { BIT, BOT_POST } from "../../lib/special.js";

export const MAX_CHANNELS = 5;

// 処分(メニューの選択肢)。値は "<種類>" か "<種類>:<秒>"
export const ACTIONS = [
  { value: "ban:3600", label: "BAN(直近1時間の投稿も削除)", kind: "ban", sec: 3600 },
  { value: "ban:86400", label: "BAN(直近24時間の投稿も削除)", kind: "ban", sec: 86400 },
  { value: "ban:604800", label: "BAN(直近7日の投稿も削除)", kind: "ban", sec: 604800 },
  { value: "ban:0", label: "BAN(過去の投稿は残す)", kind: "ban", sec: 0 },
  { value: "kick", label: "キック", kind: "kick" },
  { value: "timeout:600", label: "タイムアウト 10分", kind: "timeout", sec: 600 },
  { value: "timeout:3600", label: "タイムアウト 1時間", kind: "timeout", sec: 3600 },
  { value: "timeout:86400", label: "タイムアウト 1日", kind: "timeout", sec: 86400 },
  { value: "timeout:604800", label: "タイムアウト 7日", kind: "timeout", sec: 604800 },
  { value: "delete", label: "処分しない(記録・カウントのみ)", kind: "delete" }, // 値は以前の「投稿の削除のみ」のまま
  // 警告(/warn)を加算する。処分は警告の自動処分(警告レベルに応じたタイムアウト・キック・BAN)に従う
  ...[1, 2, 3, 4, 5].map((points) => ({ value: `warn:${points}`, label: `警告 +${points}点(警告レベルに応じて自動処分)`, kind: "warn", points })),
];
export const actionOf = (v) => ACTIONS.find((a) => a.value === v) ?? ACTIONS[0];

// 偽装の投稿の頻度(1日の回数)
export const DECOY_FREQS = [
  { value: "rare", label: "1日1回", n: 1 },
  { value: "few", label: "1日4回", n: 4 },
  { value: "often", label: "1日10回", n: 10 },
];
export const freqOf = (v) => DECOY_FREQS.find((f) => f.value === v) ?? DECOY_FREQS[1];

export const DEFAULTS = {
  channels: [],
  action: "ban:3600",
  exemptRoles: [], // 処分しないロール(管理者・「サーバーの管理」を持つ人・botは常に除外)
  dm: true, // 処分の前に、理由を本人にDMで送る
  deleteMessage: true, // 引っかかった投稿を削除する(オフなら残す。BANの「直近の投稿も削除」を選んだときは、BANで消える)
  counter: true, // 警告文に「捕まえた数」を表示する
  decoyRename: false, // 偽装: チャンネル名を毎日変える(decoy.js)
  decoyChat: false, // 偽装: ときどき短い文を送ってすぐ消す
  decoyFreq: "few", // 偽装の投稿の頻度(DECOY_FREQS)
  permsChannels: [], // 権限を自動設定したチャンネル(次からは人の投稿があっても設定し直す)
  warningTitle: "このチャンネルに書き込まないでください",
  warning:
    "このチャンネルは、荒らし・スパムbot対策の罠です。ほかの用途には使いません。\n\nここに書き込むと、自動で **{action}** されます。**この文を読んでいるあなたは大丈夫です。何も送らないでください。**",
};

const cfgKey = (gid) => `honeypot:cfg:${gid}`;
const INDEX_KEY = "honeypot:channels";
const DECOY_KEY = "honeypot:decoy";

export async function loadHc(env, gid) {
  let s = {};
  try {
    s = JSON.parse((await env.KV.get(cfgKey(gid))) || "{}");
  } catch {}
  return { ...DEFAULTS, ...s };
}

async function readIndex(env, key) {
  try {
    const o = JSON.parse((await env.KV.get(key)) || "{}");
    return o && typeof o === "object" ? o : {};
  } catch {
    return {};
  }
}
export const channelIndex = (env) => readIndex(env, INDEX_KEY);
export const decoyIndex = (env) => readIndex(env, DECOY_KEY);

// 偽装の一覧を、このサーバーの設定に合わせる(変わったときだけ書く)
async function syncDecoy(env, gid, cfg) {
  const idx = await decoyIndex(env);
  const mine = () => JSON.stringify(Object.keys(idx).filter((id) => idx[id]?.g === gid).sort().map((id) => [id, idx[id]]));
  const before = mine();
  for (const id of Object.keys(idx)) if (idx[id]?.g === gid) delete idx[id];
  const c = cfg.decoyChat ? freqOf(cfg.decoyFreq).n : 0;
  if (cfg.decoyRename || c) for (const id of cfg.channels) idx[id] = { g: gid, r: cfg.decoyRename ? 1 : 0, c };
  if (mine() !== before) await env.KV.put(DECOY_KEY, JSON.stringify(idx));
}

// 保存する。対象チャンネルが変わったら一覧も更新して true を返す(Gatewayに取り直しを頼むため)
export async function saveHc(env, gid, cfg) {
  await env.KV.put(cfgKey(gid), JSON.stringify(cfg));
  await syncDecoy(env, gid, cfg);
  const idx = await channelIndex(env);
  const before = Object.keys(idx).filter((id) => idx[id] === gid).sort().join(",");
  const after = [...cfg.channels].sort().join(",");
  if (before === after) return false;
  for (const id of Object.keys(idx)) if (idx[id] === gid) delete idx[id];
  for (const id of cfg.channels) idx[id] = gid;
  await env.KV.put(INDEX_KEY, JSON.stringify(idx));
  return true;
}

// 警告文({action} を処分の名前にする)
export const warningText = (cfg) => cfg.warning.replaceAll("{action}", actionName(cfg));
export function actionName(cfg) {
  const a = actionOf(cfg.action);
  if (a.kind === "delete") return cfg.deleteMessage ? "投稿を削除" : "記録";
  if (a.kind === "warn") return "警告";
  return a.kind === "ban" ? "BAN" : a.kind === "kick" ? "キック" : a.label;
}

// 各チャンネルに投稿する警告文。counter がオンなら「捕まえた数」の押せないボタンをつける(オフなら外す)
export const warningMessage = (cfg, caught = 0) => ({
  embeds: [{ title: cfg.warningTitle.slice(0, 256), description: warningText(cfg).slice(0, 4000), color: 0xf0b232 }],
  components: cfg.counter
    ? [{ type: 1, components: [{ type: 2, style: 2, custom_id: "honeypot_count", label: `捕まえた数: ${caught}`, emoji: { name: "🍯" }, disabled: true }] }]
    : [],
  allowed_mentions: { parse: [] },
});

// ハニーポットのチャンネルの権限(lib/special.js): 誰でも見られて自由に書き込める(罠なので)。botは投稿の削除もできる
export const channelRules = (gid, appId) => [
  { id: appId, type: 1, allow: BOT_POST | BIT.MANAGE_MESSAGES },
  { id: gid, type: 0, allow: BIT.VIEW | BIT.SEND | BIT.HISTORY },
];
export const RULES_TEXT = "誰でも見られて、自由に書き込める";

// ハニーポットの設定(KV)
// KV: honeypot:cfg:<guild> = 設定
//     honeypot:channels    = { [チャンネルID]: サーバーID }(Gatewayが転送前の絞り込みに使う。KV.list を使わずに済むよう1キーにまとめる)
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
  { value: "delete", label: "投稿の削除のみ", kind: "delete" },
];
export const actionOf = (v) => ACTIONS.find((a) => a.value === v) ?? ACTIONS[0];

export const DEFAULTS = {
  channels: [],
  action: "ban:3600",
  exemptRoles: [], // 処分しないロール(管理者・「サーバーの管理」を持つ人・botは常に除外)
  dm: true, // 処分の前に、理由を本人にDMで送る
  warning: "⚠️ このチャンネルは荒らし・スパム対策用です。**ここに書き込むと {action} されます。**\n誤って書き込まないようご注意ください。",
};

const cfgKey = (gid) => `honeypot:cfg:${gid}`;
const INDEX_KEY = "honeypot:channels";

export async function loadHc(env, gid) {
  let s = {};
  try {
    s = JSON.parse((await env.KV.get(cfgKey(gid))) || "{}");
  } catch {}
  return { ...DEFAULTS, ...s };
}

export async function channelIndex(env) {
  try {
    const o = JSON.parse((await env.KV.get(INDEX_KEY)) || "{}");
    return o && typeof o === "object" ? o : {};
  } catch {
    return {};
  }
}

// 保存する。対象チャンネルが変わったら一覧も更新して true を返す(Gatewayに取り直しを頼むため)
export async function saveHc(env, gid, cfg) {
  await env.KV.put(cfgKey(gid), JSON.stringify(cfg));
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
  return a.kind === "ban" ? "BAN" : a.kind === "kick" ? "キック" : a.kind === "timeout" ? a.label : "投稿を削除";
}

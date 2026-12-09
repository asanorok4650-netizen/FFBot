// 認証(verify)の設定(KV)と、設定から作る部品。動作(index.js)と編集パネル(panel.js)の両方から使う
// KV: verify:cfg:<guild> = 設定
//     verify:join        = 参加時に未認証ロールを付けるサーバーIDの配列(Gatewayが転送前の絞り込みに使う。KV.list を使わずに済むよう1キーにまとめる)
import { colorOf } from "../../lib/ui.js";
import { BIT, TALK, BOT_POST } from "../../lib/special.js";

export const DEFAULTS = {
  method: "button", // button(ボタンのみ) / math(計算問題) / code(コード入力) / web(Web認証・サブ垢対策。web.js)
  torPolicy: "block", // Web認証で Tor からのとき: block(拒否) / log(認証してログに出す) / allow(何もしない)
  vpnPolicy: "log", // Web認証で VPN・データセンター(推測)からのとき: 同上
  verifiedRoles: [], // 認証したら付与するロール(最大5)
  unverifiedRole: null, // 未認証ロール(参加時に付与・認証時に解除)
  joinRole: false, // 参加時に未認証ロールを付与する(Gateway と Server Members Intent が必要)
  minAgeDays: 0, // アカウント作成からこの日数未満なら認証させない
  autoReverify: false, // 警告されたら自動で再認証を求める(方式が web で、Web認証の記録がない認証済みの人だけ。reverify.js)
  reverifyText: "", // 再認証のお願い(DM)の本文。空なら REVERIFY_TEXT
  channelId: null, // 最後にパネルを送ったチャンネル(認証チャンネル。おまかせ導入で作ったチャンネルを覚えておく)
  permsChannel: null, // 権限を自動設定したチャンネル(次からは人の投稿があっても設定し直す)
  posts: [], // 送信済みのパネル [{ c: チャンネルID, m: メッセージID }](文面を変えたら書き換える。lib/posted.js)
  panel: {
    title: "✅ 認証",
    description: "サーバーを利用するには、下のボタンを押して認証してください。",
    color: "#57F287",
    button: "認証する",
    image: "",
  },
};

export const METHODS = {
  button: { label: "ボタンのみ", description: "ボタンを押すだけで認証(一番かんたん)" },
  math: { label: "計算問題", description: "表示された足し算・引き算の答えを入力" },
  code: { label: "コード入力", description: "表示された6文字のコードを入力" },
  web: { label: "Web認証(サブ垢対策)", description: "ブラウザで認証。同じ端末・ブラウザのサブ垢を見つける" },
};

// Web認証の Tor・VPN の扱い
export const NET_POLICIES = {
  block: { label: "拒否", description: "認証させない(ログに出す)" },
  log: { label: "認証してログに出す", description: "認証させて、セキュリティログに接続元を出す" },
  allow: { label: "何もしない", description: "ふつうに認証させる" },
};

// 再認証のお願い(DM)の本文の既定。タイトル・サーバー名・理由・認証パネルへのボタンは固定で付く(reverify.js)
export const REVERIFY_TEXT = "認証が終わるまで、サーバーの一部のチャンネルが使えません。お手数ですが、もう一度認証してください。";
export const REVERIFY_MAX = 1000;

const cfgKey = (gid) => `verify:cfg:${gid}`;
const JOIN_KEY = "verify:join";

export async function loadVc(env, gid) {
  let s = {};
  try {
    s = JSON.parse((await env.KV.get(cfgKey(gid))) || "{}");
  } catch {}
  return { ...DEFAULTS, ...s, panel: { ...DEFAULTS.panel, ...s.panel } };
}

// 参加時に未認証ロールを付けるか(付けるロールが決まっていて、オンのとき)
export const joinActive = (cfg) => Boolean(cfg.joinRole && cfg.unverifiedRole);

// 保存する。参加時の付与のオン・オフが変わったら、サーバーIDの一覧も更新して true を返す(Gatewayに取り直しを頼むため)
export async function saveVc(env, gid, cfg) {
  await env.KV.put(cfgKey(gid), JSON.stringify(cfg));
  const list = await joinGuilds(env);
  const on = joinActive(cfg);
  if (on === list.includes(gid)) return false;
  await env.KV.put(JOIN_KEY, JSON.stringify(on ? [...list, gid] : list.filter((x) => x !== gid)));
  return true;
}

export async function joinGuilds(env) {
  try {
    const a = JSON.parse((await env.KV.get(JOIN_KEY)) || "[]");
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}

// 導入済みか(付与か解除のどちらかのロールが決まっていれば、認証として意味がある)
export const isReady = (cfg) => cfg.verifiedRoles.length > 0 || Boolean(cfg.unverifiedRole);

// 認証パネル(誰でも押せるボタン付き)
export function panelMessage(cfg) {
  const p = cfg.panel;
  return {
    embeds: [{ title: p.title, description: p.description, color: colorOf(p.color), ...(p.image ? { image: { url: p.image } } : {}) }],
    components: [{ type: 1, components: [{ type: 2, style: 3, label: p.button, custom_id: "verify_go" }] }],
  };
}

// 認証チャンネルの権限(lib/special.js)。誰も発言できないようにして、
//   参加時に未認証ロールを付けるなら: 未認証の人だけが見られる(@everyone から隠す)
//   付けないなら: 全員が見られて、認証後に付与するロールの人からは隠す
export function channelRules(cfg, gid, appId) {
  const hide = joinActive(cfg);
  return [
    { id: appId, type: 1, allow: BOT_POST },
    { id: gid, type: 0, deny: TALK | (hide ? BIT.VIEW : 0n), clear: hide ? 0n : BIT.VIEW },
    ...(cfg.unverifiedRole ? [{ id: cfg.unverifiedRole, type: 0, allow: BIT.VIEW | BIT.HISTORY, deny: TALK }] : []),
    ...cfg.verifiedRoles.map((id) => ({ id, type: 0, ...(hide ? { clear: BIT.VIEW } : { deny: BIT.VIEW }) })),
  ];
}
export function rulesText(cfg) {
  if (joinActive(cfg)) return "誰も発言できない・未認証ロールの人だけが見られる";
  return `誰も発言できない${cfg.verifiedRoles.length ? "・認証済みの人からは見えない" : ""}`;
}

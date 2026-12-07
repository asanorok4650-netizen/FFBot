// 認証(verify)の設定(KV)と、設定から作る部品。動作(index.js)と編集パネル(panel.js)の両方から使う
// KV: verify:cfg:<guild> = 設定
//     verify:join        = 参加時に未認証ロールを付けるサーバーIDの配列(Gatewayが転送前の絞り込みに使う。KV.list を使わずに済むよう1キーにまとめる)
import { colorOf } from "../../lib/ui.js";

export const DEFAULTS = {
  method: "button", // button(ボタンのみ) / math(計算問題) / code(コード入力)
  verifiedRoles: [], // 認証したら付与するロール(最大5)
  unverifiedRole: null, // 未認証ロール(参加時に付与・認証時に解除)
  joinRole: false, // 参加時に未認証ロールを付与する(Gateway と Server Members Intent が必要)
  minAgeDays: 0, // アカウント作成からこの日数未満なら認証させない
  channelId: null, // 最後にパネルを送ったチャンネル(おまかせ導入で作ったチャンネルを覚えておく)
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
};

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

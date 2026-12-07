// チケットの設定(KV)と、設定から作る部品(パネル・編集モーダル)。動作(index.js)と編集パネル(panel.js)の両方から使う
// KV: ticket:cfg:<guild> = 設定
import { dc } from "../../lib/discord.js";

// 専用チャンネルで許可する権限: 見る・送信・埋め込み・ファイル添付・履歴を読む
export const PERM = "117760";

export const DEFAULTS = {
  categoryId: null,
  logChannelId: null,
  staffRoleId: null,
  cooldownMin: 5,
  maxOpen: 1,
  useFile: true,
  panel: { title: "おらチケット開けっ、チケット開けんだよホラ", description: "下のボタンからチケットを作成できるゾ\n無駄なチケット作成はやめてくれよ...(絶望)", color: "#5865F2", button: "チケットを作る", image: "" },
  form: {
    modalTitle: "チケットを作成",
    subjectLabel: "件名",
    bodyLabel: "内容",
    fileLabel: "画像(任意)",
    welcome: "{user} チケットを作成しました。担当者が来るまでお待ちください。",
  },
};


const cfgKey = (gid) => `ticket:cfg:${gid}`;

export async function loadTc(env, gid) {
  const s = JSON.parse((await env.KV.get(cfgKey(gid))) || "{}");
  return { ...DEFAULTS, ...s, panel: { ...DEFAULTS.panel, ...s.panel }, form: { ...DEFAULTS.form, ...s.form } };
}
export const saveTc = (env, gid, cfg) => env.KV.put(cfgKey(gid), JSON.stringify(cfg));

export const str = (v) => String(v ?? "").trim();
export const colorOf = (s) => {
  const n = parseInt(String(s).replace("#", ""), 16);
  return Number.isNaN(n) ? 0x5865f2 : n & 0xffffff;
};

// モーダル用の部品(Label で包む形式)
export const label = (text, component) => ({ type: 18, label: text, component });
export const textInput = (id, { style = 1, value, required = true, max } = {}) => ({
  type: 4,
  custom_id: id,
  style,
  required,
  ...(value ? { value } : {}),
  ...(max ? { max_length: max } : {}),
});

// 送信されたモーダルの値を { custom_id: 値 } にする(ファイルは添付IDの配列)
export function modalValues(i) {
  const out = {};
  for (const row of i.data.components ?? []) {
    const c = row.component ?? row.components?.[0];
    if (c) out[c.custom_id] = c.values ?? c.value;
  }
  return out;
}

// 設定したカテゴリ・ログチャンネル・対応ロールがまだ存在するか調べる(消えていたら true)
export async function findMissing(env, gid, cfg) {
  const get = (path) => dc(env, path).catch(() => null);
  const [cat, log, roles] = await Promise.all([
    cfg.categoryId ? get(`/channels/${cfg.categoryId}`) : null,
    cfg.logChannelId ? get(`/channels/${cfg.logChannelId}`) : null,
    cfg.staffRoleId ? get(`/guilds/${gid}/roles`) : null,
  ]);
  let staff = false;
  if (roles?.ok) staff = !(await roles.json()).some((r) => r.id === cfg.staffRoleId);
  return { category: cat?.status === 404, log: log?.status === 404, staff };
}

export function panelMessage(cfg) {
  const p = cfg.panel;
  return {
    embeds: [{ title: p.title, description: p.description, color: colorOf(p.color), ...(p.image ? { image: { url: p.image } } : {}) }],
    components: [{ type: 1, components: [{ type: 2, style: 1, label: p.button, custom_id: "ticket_open" }] }],
  };
}

// 今の値を入れた状態で編集モーダルを開く
export function panelModal(cfg) {
  const p = cfg.panel;
  return {
    type: 9,
    data: {
      custom_id: "ticket_edit_panel",
      title: "パネルの編集",
      components: [
        label("タイトル", textInput("title", { value: p.title, max: 256 })),
        label("説明文", textInput("description", { style: 2, value: p.description, max: 1000 })),
        label("色(例 #5865F2)", textInput("color", { value: p.color, max: 7 })),
        label("ボタンの文字", textInput("button", { value: p.button, max: 80 })),
        label("画像URL(任意)", textInput("image", { value: p.image, required: false, max: 500 })),
      ],
    },
  };
}

export function formModal(cfg) {
  const f = cfg.form;
  return {
    type: 9,
    data: {
      custom_id: "ticket_edit_form",
      title: "フォームの編集",
      components: [
        label("フォームのタイトル", textInput("modalTitle", { value: f.modalTitle, max: 45 })),
        label("件名欄の名前", textInput("subjectLabel", { value: f.subjectLabel, max: 45 })),
        label("内容欄の名前", textInput("bodyLabel", { value: f.bodyLabel, max: 45 })),
        label("画像欄の名前", textInput("fileLabel", { value: f.fileLabel, max: 45 })),
        label("チケット内の最初の文({user}で本人にメンション)", textInput("welcome", { style: 2, value: f.welcome, max: 1000 })),
      ],
    },
  };
}


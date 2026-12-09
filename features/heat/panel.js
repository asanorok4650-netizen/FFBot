// 荒らし対策(Heat)の編集パネル(管理者のみ)。/secure panel(features/secure)の一覧のメニューから開く
//
// 基本のパネル:
//   1. 強さ(プリセット)  2. 処罰  3. 見ないロール(最大10)  4. 見ないチャンネル(最大25)
//   5. [オン/オフ] [📝 ブラックリスト] [🔗 このサーバーの招待: 許可/禁止] [⚙️ 高度な設定] [← 一覧に戻る]
// 高度な設定(同じメッセージを切り替える):
//   1. ログチャンネル(処罰・レポートの送り先)
//   2. [加点 (1)] [加点 (2)] [ライン・減少] [↩️ プリセットに戻す] [← 基本の設定へ]
// 加点などの数値はモーダルで入れる(1つ5項目まで)。2つの数値を持つ項目は「6/30」のように1欄に書く
// 変えた値はプリセットとの差分(custom)だけ保存する。プリセットを選び直すと差分は消える
import { json, reply, isAdmin } from "../../lib/interactions.js";
import { label, textInput, modalValues, noteEmbed } from "../../lib/ui.js";
import { direct } from "../../lib/memo.js";
import { pokeGateway } from "../../lib/gateway.js";
import { loadHeat, saveHeat, valuesOf, isCustom, diffCustom, ACTIONS, actionOf, MAX_BLACKLIST, MAX_EXEMPT_ROLES, MAX_EXEMPT_CHANNELS } from "./config.js";
import { PRESETS, baseOf, normalize } from "./score.js";

const NO_PERM = "この操作には「管理者」権限が必要です。";
const GATEWAY_NOTE =
  "荒らし対策は Gateway(Render)が動いている間だけ働きます。本文を見る判定(同じ内容・広告・リンク・ブラックリスト)には、Developer Portal の **Message Content Intent** と、Render の環境変数 `ENABLE_MESSAGE_CONTENT=1` が必要です(`/gateway check` で確認できます)。";
const R = (ids) => ids.map((id) => `<@&${id}>`).join(" ");
const C = (ids) => ids.map((id) => `<#${id}>`).join(" ");

// 高度な設定のモーダルの項目。keys が2つなら「a/b」で入れる
const FORMS = {
  1: {
    title: "加点 (1)",
    fields: [
      { id: "post", label: "投稿ごとの基本点", keys: ["post"] },
      { id: "burst", label: "連投の追加点 / 連投とみなす秒数", keys: ["burst", "burstSec"] },
      { id: "similar", label: "同じ・似た内容の繰り返し(直近1分)", keys: ["similar"] },
      { id: "mention", label: "メンション1件 / @everyone・@here", keys: ["mention", "everyone"] },
      { id: "emoji", label: "絵文字1個 / 何個までは数えない", keys: ["emoji", "emojiFree"] },
    ],
  },
  2: {
    title: "加点 (2)",
    fields: [
      { id: "link", label: "添付ファイル・URL 1件", keys: ["link"] },
      { id: "invite", label: "広告(Discord の招待リンク)", keys: ["invite"] },
      { id: "danger", label: "危険なリンク(短縮URL・偽ドメインなど)", keys: ["danger"] },
      { id: "blacklist", label: "ブラックリストの語・URL", keys: ["blacklist"] },
      { id: "long", label: "長文(1000文字超)・改行の連打(20行超)", keys: ["long"] },
    ],
  },
  3: {
    title: "ライン・減少",
    fields: [
      { id: "punish", label: "処罰ライン(この Heat を超えたら処罰)", keys: ["punish"] },
      { id: "report", label: "レポートライン(0でオフ。処罰ラインより下)", keys: ["report"] },
      { id: "decay", label: "減少の速さ(10秒あたり)", keys: ["decay"] },
      { id: "cooldownMin", label: "処罰したあと同じ人を見ない時間(分)", keys: ["cooldownMin"] },
      { id: "reportMin", label: "レポートの間隔(分。この間は1通まで)", keys: ["reportMin"] },
    ],
  },
};
const RANGE = { burstSec: [1, 30], emojiFree: [0, 50], punish: [10, 1000], report: [0, 1000], decay: [1, 1000], cooldownMin: [1, 60], reportMin: [1, 1440] };
const rangeOf = (k) => RANGE[k] ?? [0, 200];
const KEY_NAMES = Object.fromEntries(Object.values(FORMS).flatMap((f) => f.fields.flatMap((x) => x.keys.map((k, n) => [k, x.keys.length > 1 ? `${x.label.split(" / ")[n]}` : x.label]))));

// /secure panel の一覧に出す1行
export async function heatSummary(env, gid, once = direct) {
  const cfg = await once(loadHeat, env, gid);
  if (!cfg.enabled) return { ready: false, text: "⬜ オフ" };
  const v = valuesOf(cfg);
  return { ready: true, text: `✅ オン — 強さ ${isCustom(cfg) ? "カスタム" : PRESETS[cfg.preset].label} / 処罰 ${actionOf(cfg.action).label}(Heat ${v.punish})` };
}

const button = (custom_id, text, style = 2, disabled = false) => ({ type: 2, style, custom_id, label: text, disabled });
const linesText = (v) => `処罰ライン **${v.punish}** / レポートライン **${v.report || "オフ"}** / 10秒で **${v.decay}** 減る`;

// ---------- 基本のパネル ----------
export async function heatPanel(env, gid, note = "") {
  const cfg = await loadHeat(env, gid);
  const v = valuesOf(cfg);
  const lines = [
    `**状態:** ${cfg.enabled ? "オン" : "オフ"}`,
    `**強さ:** ${PRESETS[cfg.preset].label}${isCustom(cfg) ? "(高度な設定で変更あり)" : ""} — ${linesText(v)}`,
    `**処罰:** ${actionOf(cfg.action).label}(処罰した人の直近の投稿は削除します)`,
    `**見ないロール:** ${cfg.exemptRoles.length ? R(cfg.exemptRoles) : "なし"}(管理者・「サーバーの管理」を持つ人・オーナー・botは常に除外)`,
    `**見ないチャンネル:** ${cfg.exemptChannels.length ? C(cfg.exemptChannels) : "なし"}`,
    `**ブラックリスト:** ${cfg.blacklist.length ? `${cfg.blacklist.length}件` : "なし"}`,
    `**このサーバーの招待リンク:** ${cfg.allowOwnInvite ? "広告として数えない" : "ほかと同じく広告として数える"}`,
    `**ログ:** ${cfg.logChannelId ? `<#${cfg.logChannelId}>` : "セキュリティログ"}`,
    "",
    "投稿ごとに、投稿頻度・同じ内容・メンション・絵文字・添付/リンク・広告・危険なリンク・ブラックリストから **Heat** がたまり、時間で減ります。処罰ラインを超えると自動で処罰し、レポートラインを超えるとログに Heat の高い人の一覧を送ります。",
    "",
    `※ ${GATEWAY_NOTE}`,
  ];
  return {
    embeds: [{ title: `🔥 荒らし対策(Heat) ${cfg.enabled ? "✅" : "⬜"}`, description: lines.join("\n").slice(0, 4000), color: 0xe67e22 }, ...noteEmbed(note)],
    components: [
      {
        type: 1,
        components: [
          {
            type: 3,
            custom_id: "heat_p:preset",
            placeholder: "強さ",
            options: Object.entries(PRESETS).map(([value, p]) => ({
              label: `強さ: ${p.label}`,
              value,
              description: `処罰 ${p.punish} / レポート ${p.report} / 10秒で ${p.decay} 減る${value === cfg.preset && isCustom(cfg) ? "(選び直すと高度な設定は消えます)" : ""}`.slice(0, 100),
              default: value === cfg.preset,
            })),
          },
        ],
      },
      { type: 1, components: [{ type: 3, custom_id: "heat_p:action", placeholder: "処罰", options: ACTIONS.map((x) => ({ label: `処罰: ${x.label}`.slice(0, 100), value: x.value, default: x.value === cfg.action })) }] },
      {
        type: 1,
        components: [
          { type: 6, custom_id: "heat_p:xr", placeholder: "🛟 見ないロール(運営・信頼できるメンバーなど)", min_values: 0, max_values: MAX_EXEMPT_ROLES, ...(cfg.exemptRoles.length ? { default_values: cfg.exemptRoles.map((id) => ({ id, type: "role" })) } : {}) },
        ],
      },
      {
        type: 1,
        components: [
          {
            type: 8,
            custom_id: "heat_p:xc",
            placeholder: "🔕 見ないチャンネル(スパム可の遊び場など)",
            min_values: 0,
            max_values: MAX_EXEMPT_CHANNELS,
            channel_types: [0, 2, 5, 15],
            ...(cfg.exemptChannels.length ? { default_values: cfg.exemptChannels.map((id) => ({ id, type: "channel" })) } : {}),
          },
        ],
      },
      {
        type: 1,
        components: [
          button("heat_p:on", cfg.enabled ? "🔥 オン" : "⬜ オフ", cfg.enabled ? 3 : 2),
          button("heat_p:bl", `📝 ブラックリスト(${cfg.blacklist.length})`),
          button("heat_p:inv", `🔗 このサーバーの招待: ${cfg.allowOwnInvite ? "許可" : "禁止"}`, cfg.allowOwnInvite ? 1 : 2),
          button("heat_p:adv", "⚙️ 高度な設定"),
          button("sc:home", "← 一覧に戻る"),
        ],
      },
    ],
    allowed_mentions: { parse: [] },
  };
}

// ---------- 高度な設定 ----------
export async function advancedPanel(env, gid, note = "") {
  const cfg = await loadHeat(env, gid);
  const v = valuesOf(cfg);
  const base = baseOf(cfg.preset);
  const show = (k) => `${KEY_NAMES[k]}: **${v[k]}**${k in cfg.custom ? ` ✏️(プリセット ${base[k]})` : ""}`;
  const block = (n) => FORMS[n].fields.flatMap((f) => f.keys).map(show).join("\n");
  return {
    embeds: [
      {
        title: "🔥 荒らし対策 — ⚙️ 高度な設定",
        description: [
          `もとのプリセット: **${PRESETS[cfg.preset].label}**。✏️ はプリセットから変えた値です。下のボタンから数値を変えられます(2つの数値を持つ項目は「6/30」のように入力)。`,
          "",
          `**加点 (1)**\n${block(1)}`,
          "",
          `**加点 (2)**\n${block(2)}`,
          "",
          `**ライン・減少**\n${block(3)}`,
          "",
          `**ログ:** ${cfg.logChannelId ? `<#${cfg.logChannelId}>` : "未選択(セキュリティログ)"}`,
        ]
          .join("\n")
          .slice(0, 4000),
        color: 0xe67e22,
      },
      ...noteEmbed(note),
    ],
    components: [
      {
        type: 1,
        components: [
          {
            type: 8,
            custom_id: "heat_p:log",
            placeholder: "📝 処罰・レポートの送り先(未選択ならセキュリティログ)",
            min_values: 0,
            max_values: 1,
            channel_types: [0, 5],
            ...(cfg.logChannelId ? { default_values: [{ id: cfg.logChannelId, type: "channel" }] } : {}),
          },
        ],
      },
      {
        type: 1,
        components: [
          button("heat_p:m1", "加点 (1)"),
          button("heat_p:m2", "加点 (2)"),
          button("heat_p:m3", "ライン・減少"),
          button("heat_p:reset", "↩️ プリセットに戻す", 4, !isCustom(cfg)),
          button("heat_p:main", "← 基本の設定へ"),
        ],
      },
    ],
    allowed_mentions: { parse: [] },
  };
}

function formModal(n, cfg) {
  const v = valuesOf(cfg);
  return {
    type: 9,
    data: {
      custom_id: `heat_m:${n}`,
      title: `荒らし対策: ${FORMS[n].title}`,
      components: FORMS[n].fields.map((f) => label(f.label, textInput(f.id, { value: f.keys.map((k) => v[k]).join("/"), max: 20 }))),
    },
  };
}

// モーダルの値を読む。{ values } か { error }
export function parseForm(n, m, current) {
  const next = { ...current };
  for (const f of FORMS[n].fields) {
    const parts = normalize(m[f.id]).split("/").map((s) => s.trim());
    if (parts.length !== f.keys.length || parts.some((s) => !/^\d+$/.test(s))) {
      return { error: `「${f.label}」は${f.keys.length > 1 ? "「6/30」のように2つの整数" : "整数"}で入力してください。` };
    }
    for (const [n2, k] of f.keys.entries()) {
      const x = Number(parts[n2]);
      const [lo, hi] = rangeOf(k);
      if (x < lo || x > hi) return { error: `「${KEY_NAMES[k]}」は ${lo}〜${hi} で入力してください。` };
      next[k] = x;
    }
  }
  if (next.report && next.report >= next.punish) return { error: `レポートライン(${next.report})は、処罰ライン(${next.punish})より小さくしてください(0 でオフ)。` };
  return { values: next };
}

const blacklistModal = (cfg) => ({
  type: 9,
  data: {
    custom_id: "heat_m:bl",
    title: "ブラックリスト",
    components: [
      {
        type: 18,
        label: `禁止の語・URL(1行に1つ、最大${MAX_BLACKLIST}件)`,
        description: "含まれていたら大きく加点します。大文字・小文字、全角・半角は区別しません",
        component: { type: 4, custom_id: "words", style: 2, required: false, max_length: 4000, ...(cfg.blacklist.length ? { value: cfg.blacklist.join("\n") } : {}) },
      },
    ],
  },
});

// ---------- 操作 ----------
export async function handlePanel(i, env, ctx) {
  if (!isAdmin(i)) return reply(NO_PERM);
  const gid = i.guild_id;
  const id = i.data.custom_id;
  const v = i.data.values ?? [];
  const cfg = await loadHeat(env, gid);
  const save = async (patch) => {
    if (await saveHeat(env, gid, { ...cfg, ...patch })) ctx.waitUntil(pokeGateway(env)); // Gateway にすぐ取り直してもらう
  };
  const main = async (patch, note = "") => {
    if (patch) await save(patch);
    return json({ type: 7, data: await heatPanel(env, gid, note) });
  };
  const adv = async (patch, note = "") => {
    if (patch) await save(patch);
    return json({ type: 7, data: await advancedPanel(env, gid, note) });
  };

  switch (id) {
    case "heat_p:main":
      return main();
    case "heat_p:adv":
      return adv();
    case "heat_p:on":
      return main({ enabled: !cfg.enabled }, cfg.enabled ? "オフにしました。" : "オンにしました。Gateway が数秒〜15分で設定を取り直すと、判定を始めます。");
    case "heat_p:preset": {
      const preset = PRESETS[v[0]] ? v[0] : "normal";
      const had = isCustom(cfg);
      return main({ preset, custom: {} }, had ? "強さを選び直したので、高度な設定で変えた値はプリセットの値に戻しました。" : "");
    }
    case "heat_p:action":
      return main({ action: actionOf(v[0]).value });
    case "heat_p:xr":
      return main({ exemptRoles: v.slice(0, MAX_EXEMPT_ROLES) });
    case "heat_p:xc":
      return main({ exemptChannels: v.slice(0, MAX_EXEMPT_CHANNELS) });
    case "heat_p:inv":
      return main({ allowOwnInvite: !cfg.allowOwnInvite });
    case "heat_p:bl":
      return json(blacklistModal(cfg));
    case "heat_p:log":
      return adv({ logChannelId: v[0] ?? null });
    case "heat_p:m1":
    case "heat_p:m2":
    case "heat_p:m3":
      return json(formModal(id.slice(-1), cfg));
    case "heat_p:reset":
      return adv({ custom: {} }, "プリセットの値に戻しました。");

    case "heat_m:bl": {
      const words = [...new Set(String(modalValues(i).words ?? "").split("\n").map((w) => normalize(w).slice(0, 100)).filter(Boolean))];
      const over = words.length > MAX_BLACKLIST;
      return main({ blacklist: words.slice(0, MAX_BLACKLIST) }, `保存しました(${Math.min(words.length, MAX_BLACKLIST)}件)。${over ? `\n⚠️ ${MAX_BLACKLIST}件を超えた分は保存していません。` : ""}`);
    }
    case "heat_m:1":
    case "heat_m:2":
    case "heat_m:3": {
      const r = parseForm(id.slice(-1), modalValues(i), valuesOf(cfg));
      if (r.error) return adv(null, `⚠️ ${r.error}(保存していません)`);
      return adv({ custom: diffCustom(cfg.preset, r.values) }, "保存しました。");
    }
    default:
      return reply("未対応の操作です。");
  }
}

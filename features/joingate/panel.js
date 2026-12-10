// Join Gate の編集パネル(管理者のみ)。/secure panel(features/secure)の一覧のメニューから開く
//   1. 対応(既定はログだけ)  2. 確認する条件(複数)  3. ログチャンネル
//   4. [オン/オフ] [⚙️ 日数・禁止の語] [← 一覧に戻る]
// custom_id: jg_p:…(パネル)/ jg_m:form(日数・禁止の語のモーダル)
import { json, reply, isAdmin } from "../../lib/interactions.js";
import { label, textInput, modalValues, noteEmbed } from "../../lib/ui.js";
import { direct } from "../../lib/memo.js";
import { pokeGateway } from "../../lib/gateway.js";
import { CHECKS, normalize } from "./rules.js";
import { loadJg, saveJg, ACTIONS, actionOf, MAX_WORDS, AGE_RANGE } from "./config.js";

const NO_PERM = "この操作には「管理者」権限が必要です。";
const NOTE =
  "参加を見るには、Gateway(Render)が動いていて、Developer Portal の **Server Members Intent** と、Render の環境変数 `ENABLE_GUILD_MEMBERS=1` が必要です(`/gateway check` で確認できます)。botは「自己紹介」を読めないので、名前はユーザー名と表示名だけを見ます。";

const checkText = (cfg, k) => (k === "age" ? `作成から${cfg.ageDays}日未満` : CHECKS[k].label);

// /secure panel の一覧に出す1行
export async function joingateSummary(env, gid, once = direct) {
  const cfg = await once(loadJg, env, gid);
  if (!cfg.enabled) return { ready: false, text: "⬜ オフ" };
  return { ready: true, text: `✅ オン — 条件 ${cfg.checks.length}個 / ${actionOf(cfg.action).label}` };
}

const button = (custom_id, text, style = 2) => ({ type: 2, style, custom_id, label: text });

export async function joingatePanel(env, gid, note = "", cfg = null) {
  cfg ??= await loadJg(env, gid);
  const lines = [
    `**状態:** ${cfg.enabled ? "オン" : "オフ"}`,
    `**確認する条件:** ${cfg.checks.length ? cfg.checks.map((k) => checkText(cfg, k)).join(" / ") : "なし(条件を選んでください)"}`,
    `**名前の禁止の語:** ${cfg.words.length ? `${cfg.words.length}件` : "なし"}`,
    `**当てはまった人への対応:** ${actionOf(cfg.action).label}`,
    `**ログ:** ${cfg.logChannelId ? `<#${cfg.logChannelId}>` : "セキュリティログ"}`,
    "",
    "参加したアカウントが条件に当てはまるかを確かめ、当てはまった人をログに出します(数秒ごとにまとめて1通)。当てはまったことは、Anti-Join Raid の参加の Heat にも加点されます。botは見ません。",
    "",
    `※ ${NOTE}`,
  ];
  return {
    embeds: [{ title: `🚪 Join Gate ${cfg.enabled ? "✅" : "⬜"}`, description: lines.join("\n").slice(0, 4000), color: 0x95a5a6 }, ...noteEmbed(note)],
    components: [
      { type: 1, components: [{ type: 3, custom_id: "jg_p:action", placeholder: "当てはまった人への対応", options: ACTIONS.map((a) => ({ label: `対応: ${a.label}`, value: a.value, default: a.value === cfg.action })) }] },
      {
        type: 1,
        components: [
          {
            type: 3,
            custom_id: "jg_p:checks",
            placeholder: "確認する条件(複数選べます)",
            min_values: 0,
            max_values: Object.keys(CHECKS).length,
            options: Object.entries(CHECKS).map(([value, c]) => ({ label: value === "age" ? `作成から${cfg.ageDays}日未満のアカウント` : c.label, value, default: cfg.checks.includes(value) })),
          },
        ],
      },
      {
        type: 1,
        components: [
          {
            type: 8,
            custom_id: "jg_p:log",
            placeholder: "📝 ログの送り先(未選択ならセキュリティログ)",
            min_values: 0,
            max_values: 1,
            channel_types: [0, 5],
            ...(cfg.logChannelId ? { default_values: [{ id: cfg.logChannelId, type: "channel" }] } : {}),
          },
        ],
      },
      {
        type: 1,
        components: [button("jg_p:on", cfg.enabled ? "🚪 オン" : "⬜ オフ", cfg.enabled ? 3 : 2), button("jg_p:form", `⚙️ 日数・禁止の語(${cfg.words.length})`), button("sc:home", "← 一覧に戻る")],
      },
    ],
    allowed_mentions: { parse: [] },
  };
}

const formModal = (cfg) => ({
  type: 9,
  data: {
    custom_id: "jg_m:form",
    title: "Join Gate: 日数・禁止の語",
    components: [
      label(`新しいアカウントとみなす日数(${AGE_RANGE[0]}〜${AGE_RANGE[1]})`, textInput("age", { value: String(cfg.ageDays), max: 3 })),
      {
        type: 18,
        label: `名前の禁止の語(1行に1つ、最大${MAX_WORDS}件)`,
        description: "ユーザー名・表示名に含まれていたら当てはまります。大文字・小文字、全角・半角は区別しません",
        component: { type: 4, custom_id: "words", style: 2, required: false, max_length: 2000, ...(cfg.words.length ? { value: cfg.words.join("\n") } : {}) },
      },
    ],
  },
});

export async function handlePanel(i, env, ctx) {
  if (!isAdmin(i)) return reply(NO_PERM);
  const gid = i.guild_id;
  const id = i.data.custom_id;
  const v = i.data.values ?? [];
  const cfg = await loadJg(env, gid);
  const main = async (patch, note = "") => {
    const next = patch ? { ...cfg, ...patch } : cfg;
    // 値が変わったときだけ保存する(KV の書き込みを減らす)。Gateway に渡す内容が変わったら、すぐ取り直してもらう
    if (patch && JSON.stringify(next) !== JSON.stringify(cfg) && (await saveJg(env, gid, next))) ctx.waitUntil(pokeGateway(env));
    return json({ type: 7, data: await joingatePanel(env, gid, note, next) });
  };

  switch (id) {
    case "jg_p:on":
      return main(
        { enabled: !cfg.enabled },
        cfg.enabled ? "オフにしました。" : `オンにしました。Gateway が数秒〜15分で設定を取り直すと、確認を始めます。${cfg.checks.length ? "" : "\n⚠️ 確認する条件を選んでください。"}`
      );
    case "jg_p:action":
      return main({ action: actionOf(v[0]).value });
    case "jg_p:checks":
      return main({ checks: v.filter((k) => CHECKS[k]) });
    case "jg_p:log":
      return main({ logChannelId: v[0] ?? null });
    case "jg_p:form":
      return json(formModal(cfg));
    case "jg_m:form": {
      const m = modalValues(i);
      const age = Number(normalize(m.age));
      if (!Number.isInteger(age) || age < AGE_RANGE[0] || age > AGE_RANGE[1]) return main(null, `⚠️ 日数は ${AGE_RANGE[0]}〜${AGE_RANGE[1]} の整数で入力してください(保存していません)。`);
      const words = [...new Set(String(m.words ?? "").split("\n").map((w) => normalize(w).slice(0, 50)).filter(Boolean))];
      const over = words.length > MAX_WORDS;
      return main({ ageDays: age, words: words.slice(0, MAX_WORDS) }, `保存しました(禁止の語 ${Math.min(words.length, MAX_WORDS)}件)。${over ? `\n⚠️ ${MAX_WORDS}件を超えた分は保存していません。` : ""}`);
    }
    default:
      return reply("未対応の操作です。");
  }
}

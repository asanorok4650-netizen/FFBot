// /secure honeypot の編集パネル(管理者のみ)。/secure panel(features/secure)の一覧からも開く
//
// パネルの部品:
//   1. ハニーポットのチャンネル(最大5)  2. 処分  3. 処分しないロール(最大10)
//   4. [DM: オン/オフ] [✏️ 警告文] [📌 警告文を投稿] [← 一覧に戻る]
import { dc, send, editOriginal } from "../../lib/discord.js";
import { json, reply, isAdmin } from "../../lib/interactions.js";
import { label, textInput, modalValues, str, noteEmbed } from "../../lib/ui.js";
import { pokeGateway } from "../../lib/gateway.js";
import { loadHc, saveHc, ACTIONS, actionOf, warningText, MAX_CHANNELS } from "./config.js";

const NO_PERM = "この操作には「管理者」権限が必要です。";
const C = (ids) => ids.map((id) => `<#${id}>`).join(" ");
const GATEWAY_NOTE = "ハニーポットは Gateway(Render)が動いている間だけ働きます(`/gateway check` で確認できます)。";

// /secure panel の一覧に出す1行
export async function honeypotSummary(env, gid) {
  const cfg = await loadHc(env, gid);
  if (!cfg.channels.length) return { ready: false, text: "⬜ 未導入(チャンネルが未設定)" };
  return { ready: true, text: `✅ 導入済み — ${C(cfg.channels)} / 処分 ${actionOf(cfg.action).label}` };
}

// ---------- パネルの見た目 ----------
export async function honeypotPanel(env, gid, note = "") {
  const cfg = await loadHc(env, gid);
  const lines = [
    `**チャンネル:** ${cfg.channels.length ? C(cfg.channels) : "未設定"}`,
    `**処分:** ${actionOf(cfg.action).label}(投稿は常に削除)`,
    `**処分しないロール:** ${cfg.exemptRoles.length ? cfg.exemptRoles.map((id) => `<@&${id}>`).join(" ") : "なし"}(管理者・「サーバーの管理」を持つ人・botは常に除外)`,
    `**処分の前のDM:** ${cfg.dm ? "送る" : "送らない"}`,
    "",
    `**警告文のプレビュー:**\n${warningText(cfg)}`,
    "",
    `※ ${GATEWAY_NOTE}`,
  ];
  const button = (custom_id, text, style = 2, disabled = false) => ({ type: 2, style, custom_id, label: text, disabled });
  return {
    embeds: [
      {
        title: `🍯 ハニーポット ${cfg.channels.length ? "✅" : "⬜"}`,
        description: lines.join("\n").slice(0, 4000),
        color: 0xf0b232,
        footer: { text: "警告文は、チャンネルを選んだあと「📌 警告文を投稿」で各チャンネルに送ります。" },
      },
      ...noteEmbed(note),
    ],
    components: [
      {
        type: 1,
        components: [
          {
            type: 8,
            custom_id: "honeypot_p:channels",
            placeholder: `🍯 ハニーポットにするチャンネル(最大${MAX_CHANNELS})`,
            min_values: 0,
            max_values: MAX_CHANNELS,
            channel_types: [0, 5],
            ...(cfg.channels.length ? { default_values: cfg.channels.map((id) => ({ id, type: "channel" })) } : {}),
          },
        ],
      },
      {
        type: 1,
        components: [{ type: 3, custom_id: "honeypot_p:action", placeholder: "処分", options: ACTIONS.map((a) => ({ label: a.label, value: a.value, default: a.value === cfg.action })) }],
      },
      {
        type: 1,
        components: [
          {
            type: 6,
            custom_id: "honeypot_p:exempt",
            placeholder: "🛟 処分しないロール(運営・信頼できるメンバーなど)",
            min_values: 0,
            max_values: 10,
            ...(cfg.exemptRoles.length ? { default_values: cfg.exemptRoles.map((id) => ({ id, type: "role" })) } : {}),
          },
        ],
      },
      {
        type: 1,
        components: [
          button("honeypot_p:dm", `✉️ DM: ${cfg.dm ? "オン" : "オフ"}`, cfg.dm ? 1 : 2),
          button("honeypot_p:edit", "✏️ 警告文"),
          button("honeypot_p:post", "📌 警告文を投稿", 2, !cfg.channels.length),
          button("sc:home", "← 一覧に戻る"),
        ],
      },
    ],
    allowed_mentions: { parse: [] },
  };
}

// 警告文を各チャンネルに投稿する。結果の文を返す
async function postWarnings(env, cfg) {
  const ok = [];
  const ng = [];
  for (const id of cfg.channels) {
    const r = await send(env, id, { content: warningText(cfg), allowed_mentions: { parse: [] } });
    (r.ok ? ok : ng).push(id);
  }
  return [ok.length ? `✅ 警告文を投稿しました: ${C(ok)}` : "", ng.length ? `⚠️ 投稿できませんでした: ${C(ng)}(botの「メッセージを送信」権限を確認してください)` : ""]
    .filter(Boolean)
    .join("\n");
}

// ---------- おまかせ導入(/secure panel から) ----------
// チャンネル「🍯honeypot」を一番上に作って、警告文を投稿する(処分は既定の BAN・直近1時間の投稿も削除)
export async function setupHoneypot(i, env) {
  const gid = i.guild_id;
  const cfg = await loadHc(env, gid);
  if (!cfg.channels.length) {
    const r = await dc(env, `/guilds/${gid}/channels`, {
      method: "POST",
      headers: { "X-Audit-Log-Reason": encodeURIComponent(`/secure honeypot の導入 (${i.member.user.username})`) },
      body: JSON.stringify({ name: "🍯honeypot", type: 0, position: 0, topic: "荒らし・スパム対策用のチャンネルです。書き込まないでください。" }),
    });
    if (!r.ok) throw new Error(`チャンネルを作れませんでした(${r.status})。botに「チャンネルの管理」権限があるか確認してください`);
    cfg.channels = [(await r.json()).id];
  }
  if (await saveHc(env, gid, cfg)) await pokeGateway(env);
  return [`✅ ハニーポットのチャンネル ${C(cfg.channels)} を設定しました(処分: ${actionOf(cfg.action).label})。`, await postWarnings(env, cfg), `※ ${GATEWAY_NOTE}`].join("\n");
}

// ---------- 操作 ----------
const update = async (env, gid, note) => json({ type: 7, data: await honeypotPanel(env, gid, note) });

export async function handlePanel(i, env, ctx) {
  if (!isAdmin(i)) return reply(NO_PERM);
  const gid = i.guild_id;
  const id = i.data.custom_id;
  const v = i.data.values ?? [];
  const cfg = await loadHc(env, gid);
  const set = async (patch, note = "") => {
    if (await saveHc(env, gid, { ...cfg, ...patch })) ctx.waitUntil(pokeGateway(env)); // 対象チャンネルの変更をすぐGatewayに伝える
    return update(env, gid, note);
  };

  switch (id) {
    case "honeypot_p:channels":
      return set({ channels: v.slice(0, MAX_CHANNELS) }, v.length ? "「📌 警告文を投稿」で、各チャンネルに警告文を送ってください。" : "");
    case "honeypot_p:action":
      return set({ action: actionOf(v[0]).value });
    case "honeypot_p:exempt":
      return set({ exemptRoles: v });
    case "honeypot_p:dm":
      return set({ dm: !cfg.dm });
    case "honeypot_p:edit":
      return json({
        type: 9,
        data: {
          custom_id: "honeypot_m:edit",
          title: "警告文",
          components: [label("警告文({action} は処分の名前になります)", textInput("warning", { style: 2, value: cfg.warning, max: 1500 }))],
        },
      });
    case "honeypot_m:edit":
      return set({ warning: str(modalValues(i).warning) || cfg.warning }, "保存しました。投稿済みの警告文は変わらないので、「📌 警告文を投稿」で送り直してください。");
    case "honeypot_p:post":
      if (!cfg.channels.length) return update(env, gid, "⚠️ 先にチャンネルを選んでください。");
      ctx.waitUntil((async () => editOriginal(i, await honeypotPanel(env, gid, await postWarnings(env, cfg))))());
      return json({ type: 6 });
    default:
      return reply("未対応の操作です。");
  }
}

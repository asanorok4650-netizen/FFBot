// /secure カテゴリ: サーバーのセキュリティ設定をまとめる(要「管理者」権限)
//   /secure panel  … モジュールの一覧(導入状況・おまかせ導入・編集パネルへの移動)と、セキュリティログの送信先、botの権限チェック(check.js)
//   /secure ticket … チケットの編集パネル(features/ticket/panel.js)
//   /secure verify … 認証の編集パネル(features/verify/panel.js)
//   /secure lockdown … ロックダウンの編集パネル(features/lockdown/panel.js)
//   /secure honeypot … ハニーポットの編集パネル(features/honeypot/panel.js)
//   /secure permscan … 権限スキャンのパネル(features/permscan/panel.js)
//   /secure botgroup … Botグループの編集パネル(features/botgroup/panel.js)
// モジュールを増やすときは MODULES に1つ足し、編集パネルの「← 一覧に戻る」ボタンを sc:home にする
// custom_id: sc:home(一覧) / sc:mod(モジュールを選ぶ) / sc:log(ログの送信先) / sc:setup:<モジュール>(おまかせ導入)
import { editOriginal } from "../../lib/discord.js";
import { json, reply, isAdmin } from "../../lib/interactions.js";
import { noteEmbed } from "../../lib/ui.js";
import { loadSecure, saveSecure } from "./store.js";
import { permCheck } from "./check.js";
import { ticketPanel, ticketSummary, setupTicket } from "../ticket/panel.js";
import { verifyPanel, verifySummary, setupVerify } from "../verify/panel.js";
import { lockdownPanel, lockdownSummary } from "../lockdown/panel.js";
import { honeypotPanel, honeypotSummary, setupHoneypot } from "../honeypot/panel.js";
import { permscanPanel, permscanSummary } from "../permscan/panel.js";
import { botgroupPanel, botgroupSummary, setupBotgroup } from "../botgroup/panel.js";

export { command } from "./command.js";
export const prefix = "sc:";

const NO_PERM = "この操作には「管理者」権限が必要です。";
const COLOR = 0x2b2d31;

// モジュールの一覧。summary は一覧に出す1行 { ready, text }、open は編集パネル(check: 設定したチャンネル等が残っているか確かめる)、setup はおまかせ導入(結果の文を返す)
const MODULES = [
  {
    key: "ticket",
    name: "チケット",
    emoji: "🎫",
    description: "お問い合わせ用の専用チャンネルを作るパネル",
    summary: ticketSummary,
    open: (env, gid, note, { check = true } = {}) => ticketPanel(env, gid, note, { check }),
    setup: setupTicket,
  },
  {
    key: "verify",
    name: "認証",
    emoji: "🔐",
    description: "ボタン・計算問題・コード入力で認証してロールを付与",
    summary: verifySummary,
    open: (env, gid, note) => verifyPanel(env, gid, note),
    setup: setupVerify,
  },
  {
    key: "lockdown",
    name: "ロックダウン",
    emoji: "🚨",
    description: "緊急時に全チャンネルの送信を一括で停止・復元",
    summary: lockdownSummary,
    open: (env, gid, note) => lockdownPanel(env, gid, note),
    // 導入作業はいらない(setup なし)
  },
  {
    key: "honeypot",
    name: "ハニーポット",
    emoji: "🍯",
    description: "書き込んだ人を自動で処分する罠チャンネル",
    summary: honeypotSummary,
    open: (env, gid, note) => honeypotPanel(env, gid, note),
    setup: setupHoneypot,
  },
  {
    key: "permscan",
    name: "権限スキャン",
    emoji: "🔍",
    description: "高度な権限を持つロールを探して警告・権限を外す",
    summary: permscanSummary,
    open: (env, gid, note, opts = {}) => permscanPanel(env, gid, note, opts),
    // 導入作業はいらない(setup なし)
  },
  {
    key: "botgroup",
    name: "Botグループ",
    emoji: "🤖",
    description: "サーバーのbot全員に、共通のBotロール(権限なし)を自動で付ける",
    summary: botgroupSummary,
    open: (env, gid, note) => botgroupPanel(env, gid, note),
    setup: setupBotgroup,
  },
];
// 準備中のモジュール(一覧に表示だけする)。例: { emoji: "🧪", name: "名前", text: "説明" }
const PLANNED = [];

// ---------- 一覧 ----------
async function home(env, gid, note = "") {
  const [sec, perm, ...sums] = await Promise.all([
    loadSecure(env, gid),
    permCheck(env, gid).catch((e) => ({ ok: false, text: `⚠️ 確認できませんでした(${e.message})` })),
    // 1つのモジュールの失敗で一覧ごと開けなくならないようにする
    ...MODULES.map((m) => m.summary(env, gid).catch((e) => (console.error(e), { ready: true, text: `⚠️ 状態を取得できませんでした(${e.message})` }))),
  ]);
  const fields = [
    ...MODULES.map((m, n) => ({ name: `${m.emoji} ${m.name}`, value: sums[n].text })),
    ...PLANNED.map((m) => ({ name: `${m.emoji} ${m.name}`, value: `🕓 準備中 — ${m.text}` })),
    { name: `🔑 botの権限 ${perm.ok ? "✅" : "⚠️"}`, value: perm.text },
  ];
  const notInstalled = MODULES.filter((m, n) => m.setup && !sums[n].ready);
  return {
    embeds: [
      {
        title: "🛡️ セキュリティ設定",
        description: [
          `**セキュリティログ:** ${sec.logChannelId ? `<#${sec.logChannelId}>` : "未設定(2つ目のメニューで設定すると、各モジュールの記録がここに届きます)"}`,
          "",
          "1つ目のメニューで編集パネルを開けます。未導入のモジュールは、下のボタンでおまかせ導入できます(必要なチャンネル・ロールをbotが作成)。",
        ].join("\n"),
        color: COLOR,
        fields,
      },
      ...noteEmbed(note),
    ],
    components: [
      {
        type: 1,
        components: [
          {
            type: 3,
            custom_id: "sc:mod",
            placeholder: "🔧 編集するモジュールを選ぶ",
            options: MODULES.map((m, n) => ({ label: m.name, value: m.key, emoji: { name: m.emoji }, description: `${sums[n].ready ? "導入済み" : "未導入"} — ${m.description}`.slice(0, 100) })),
          },
        ],
      },
      {
        type: 1,
        components: [
          {
            type: 8,
            custom_id: "sc:log",
            placeholder: "📝 セキュリティログの送信先",
            min_values: 0,
            max_values: 1,
            channel_types: [0, 5],
            ...(sec.logChannelId ? { default_values: [{ id: sec.logChannelId, type: "channel" }] } : {}),
          },
        ],
      },
      ...(notInstalled.length
        ? [{ type: 1, components: notInstalled.slice(0, 5).map((m) => ({ type: 2, style: 1, custom_id: `sc:setup:${m.key}`, label: `${m.name}をおまかせで導入`, emoji: { name: m.emoji } })) }]
        : []),
    ],
    allowed_mentions: { parse: [] },
  };
}

// ---------- /secure ----------
export async function handleCommand(i, env) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  if (!isAdmin(i)) return reply("このコマンドには「管理者」権限が必要です。");
  const sub = i.data.options?.[0]?.name;
  if (sub === "panel") return json({ type: 4, data: { ...(await home(env, i.guild_id)), flags: 64 } });
  const m = MODULES.find((x) => x.key === sub);
  if (m) return json({ type: 4, data: { ...(await m.open(env, i.guild_id)), flags: 64 } });
  return reply("未対応のコマンドです。");
}

// ---------- 一覧の操作 ----------
export async function handleComponent(i, env, ctx) {
  if (!i.guild_id || !isAdmin(i)) return reply(NO_PERM);
  const gid = i.guild_id;
  const id = i.data.custom_id ?? "";

  if (id === "sc:home") return json({ type: 7, data: await home(env, gid) });

  if (id === "sc:mod") {
    const m = MODULES.find((x) => x.key === i.data.values?.[0]);
    return json({ type: 7, data: m ? await m.open(env, gid) : await home(env, gid, "⚠️ そのモジュールは見つかりませんでした。") });
  }

  if (id === "sc:log") {
    const sec = await loadSecure(env, gid);
    sec.logChannelId = i.data.values?.[0] ?? null;
    await saveSecure(env, gid, sec);
    return json({ type: 7, data: await home(env, gid, sec.logChannelId ? `✅ セキュリティログを <#${sec.logChannelId}> に送ります。` : "セキュリティログを止めました。") });
  }

  if (id.startsWith("sc:setup:")) {
    const m = MODULES.find((x) => x.key === id.slice("sc:setup:".length));
    if (!m) return reply("未対応の操作です。");
    // チャンネル作成などで時間がかかるので、先に「変更なし」で応答して、あとから導入したモジュールの編集パネルに切り替える
    ctx.waitUntil(
      (async () => {
        let note;
        try {
          note = await m.setup(i, env);
        } catch (e) {
          console.error(e);
          note = `⚠️ 導入できませんでした(${e.message})`;
        }
        // 作ったばかりのチャンネルは存在の確認をしない(Discord APIの呼び出しを減らす)
        await editOriginal(i, await m.open(env, gid, note, { check: false }));
      })()
    );
    return json({ type: 6 });
  }

  return reply("未対応の操作です。");
}

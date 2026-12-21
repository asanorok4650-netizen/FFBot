// /secure カテゴリ: サーバーのセキュリティ設定をまとめる(要「管理者」権限)
//   /secure panel … モジュールの一覧(導入状況・おまかせ導入・編集パネルへの移動)と、セキュリティログの送信先、botの権限チェック(check.js)
// 各モジュールの編集パネルは、それぞれの機能の panel.js にあり、一覧のメニュー(sc:mod)から開く。サブコマンドは作らない
// モジュールを増やすときは MODULES に1つ足し、編集パネルの「← 一覧に戻る」ボタンを sc:home にする(コマンドの登録し直しは不要)
// 監査ログの理由は「/secure panel(<モジュール名>): <操作> (<ユーザー>)」の形にそろえる
// custom_id: sc:home(一覧) / sc:mod(モジュールを選ぶ) / sc:log(ログの送信先) / sc:setup:<モジュール>(おまかせ導入のボタン) / sc:setupsel(おまかせ導入のメニュー)
import { editOriginal } from "../../lib/discord.js";
import { json, reply, isAdmin } from "../../lib/interactions.js";
import { noteEmbed } from "../../lib/ui.js";
import { memo } from "../../lib/memo.js";
import { loadSecure, saveSecure } from "./store.js";
import { permCheck } from "./check.js";
import { ticketPanel, ticketSummary, setupTicket } from "../ticket/panel.js";
import { verifyPanel, verifySummary, setupVerify } from "../verify/panel.js";
import { lockdownPanel, lockdownSummary } from "../lockdown/panel.js";
import { honeypotPanel, honeypotSummary, setupHoneypot } from "../honeypot/panel.js";
import { permscanPanel, permscanSummary } from "../permscan/panel.js";
import { botgroupPanel, botgroupSummary, setupBotgroup } from "../botgroup/panel.js";
import { warnPanel, warnSummary } from "../warn/panel.js";
import { heatPanel, heatSummary } from "../heat/panel.js";
import { antinukePanel, antinukeSummary } from "../antinuke/panel.js";
import { joingatePanel, joingateSummary } from "../joingate/panel.js";
import { joinraidPanel, joinraidSummary } from "../joinraid/panel.js";
import { roleguardPanel, roleguardSummary } from "../roleguard/panel.js";

export { command } from "./command.js";
export const prefix = "sc:";

const NO_PERM = "この操作には「管理者」権限が必要です。";
const COLOR = 0x2b2d31;

// モジュールの一覧。summary は一覧に出す1行 { ready, text }(引数の once で読み込みを一覧のほかの欄と共有する。lib/memo.js)、open は編集パネル(check: 設定したチャンネル等が残っているか確かめる)、setup はおまかせ導入(結果の文を返す)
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
  {
    key: "warn",
    name: "警告",
    emoji: "⚠️",
    description: "/warn・右クリックで警告。重さの合計(警告レベル)に応じて自動で処分",
    summary: warnSummary,
    open: (env, gid, note) => warnPanel(env, gid, note),
    // 導入作業はいらない(setup なし)。/warn はすぐ使える
  },
  {
    key: "heat",
    name: "荒らし対策",
    emoji: "🔥",
    description: "投稿ごとに Heat がたまり、超えたら自動で処罰(連投・同じ内容・メンション・広告・危険なリンクなど)",
    summary: heatSummary,
    open: (env, gid, note) => heatPanel(env, gid, note),
    // 導入作業はいらない(setup なし)。パネルでオンにする
  },
  {
    key: "antinuke",
    name: "Anti-Nuke",
    emoji: "🛡️",
    description: "管理者・bot も含めて、チャンネル・ロールの大量削除や大量BANなどの不審な管理操作を検知してログに出す",
    summary: antinukeSummary,
    // 操作できるのはオーナーと信頼するユーザーだけなので、開いた人を渡す
    open: (env, gid, note, { user } = {}) => antinukePanel(env, gid, note, { user }),
    // 導入作業はいらない(setup なし)。パネルでオンにする
  },
  {
    key: "joingate",
    name: "Join Gate",
    emoji: "🚪",
    description: "参加したアカウントが条件(作成からの日数・画像なし・名前の招待リンクなど)に当てはまるかを確かめてログに出す",
    summary: joingateSummary,
    open: (env, gid, note) => joingatePanel(env, gid, note),
    // 導入作業はいらない(setup なし)。パネルでオンにする
  },
  {
    key: "joinraid",
    name: "Anti-Join Raid",
    emoji: "🌊",
    description: "参加の Heat で大量参加(レイド)を検知し、ログ・招待の一時停止・認証パネルの一時停止を行う",
    summary: joinraidSummary,
    open: (env, gid, note) => joinraidPanel(env, gid, note),
    // 導入作業はいらない(setup なし)。パネルでオンにする
  },
  {
    key: "roleguard",
    name: "ロール保護",
    emoji: "👑",
    description: "管理者などのロールを、オーナーだけが付けられるようにする(ほかの人が付けたら自動で外す)",
    summary: roleguardSummary,
    // 操作できるのはオーナーだけなので、開いた人を渡す
    open: (env, gid, note, { user } = {}) => roleguardPanel(env, gid, note, { user }),
    // 導入作業はいらない(setup なし)。パネルでオンにする
  },
];
// 準備中のモジュール(一覧に表示だけする)。例: { emoji: "🧪", name: "名前", text: "説明" }
const PLANNED = [];

// おまかせ導入の行。1行に並ぶボタンは5個までなので、6つ以上ならメニューにする
function setupRow(list) {
  if (!list.length) return [];
  if (list.length <= 5) {
    return [{ type: 1, components: list.map((m) => ({ type: 2, style: 1, custom_id: `sc:setup:${m.key}`, label: `${m.name}をおまかせで導入`, emoji: { name: m.emoji } })) }];
  }
  return [
    {
      type: 1,
      components: [
        {
          type: 3,
          custom_id: "sc:setupsel",
          placeholder: `✨ おまかせで導入する(未導入 ${list.length}件)`,
          options: list.slice(0, 25).map((m) => ({ label: `${m.name}をおまかせで導入`, value: m.key, emoji: { name: m.emoji }, description: m.description.slice(0, 100) })),
        },
      ],
    },
  ];
}

// ---------- 一覧 ----------
// 一覧の各欄(botの権限・各モジュールの1行)は、同じ設定(KV)やサーバー情報(Discord API)を読むので、once でまとめて1回ずつにする
async function home(env, gid, note = "") {
  const once = memo();
  const [sec, perm, ...sums] = await Promise.all([
    once(loadSecure, env, gid),
    permCheck(env, gid, once).catch((e) => ({ ok: false, text: `⚠️ 確認できませんでした(${e.message})` })),
    // 1つのモジュールの失敗で一覧ごと開けなくならないようにする
    ...MODULES.map((m) => m.summary(env, gid, once).catch((e) => (console.error(e), { ready: true, text: `⚠️ 状態を取得できませんでした(${e.message})` }))),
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
          "1つ目のメニューで各モジュールの編集パネルを開けます。未導入のモジュールは、一番下でおまかせ導入できます(必要なチャンネル・ロールをbotが作成)。",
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
      ...setupRow(notInstalled),
    ],
    allowed_mentions: { parse: [] },
  };
}

// ---------- /secure ----------
export async function handleCommand(i, env) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  if (!isAdmin(i)) return reply("このコマンドには「管理者」権限が必要です。");
  // サブコマンドは panel だけ。登録し直す前の古いサブコマンド(/secure ticket など)が届いても、一覧を開く
  return json({ type: 4, data: { ...(await home(env, i.guild_id)), flags: 64 } });
}

// ---------- 一覧の操作 ----------
export async function handleComponent(i, env, ctx) {
  if (!i.guild_id || !isAdmin(i)) return reply(NO_PERM);
  const gid = i.guild_id;
  const id = i.data.custom_id ?? "";

  if (id === "sc:home") return json({ type: 7, data: await home(env, gid) });

  if (id === "sc:mod") {
    const m = MODULES.find((x) => x.key === i.data.values?.[0]);
    return json({ type: 7, data: m ? await m.open(env, gid, "", { user: i.member?.user?.id }) : await home(env, gid, "⚠️ そのモジュールは見つかりませんでした。") });
  }

  if (id === "sc:log") {
    const sec = await loadSecure(env, gid);
    sec.logChannelId = i.data.values?.[0] ?? null;
    await saveSecure(env, gid, sec);
    return json({ type: 7, data: await home(env, gid, sec.logChannelId ? `✅ セキュリティログを <#${sec.logChannelId}> に送ります。` : "セキュリティログを止めました。") });
  }

  if (id.startsWith("sc:setup:") || id === "sc:setupsel") {
    const key = id === "sc:setupsel" ? i.data.values?.[0] : id.slice("sc:setup:".length);
    const m = MODULES.find((x) => x.key === key);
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

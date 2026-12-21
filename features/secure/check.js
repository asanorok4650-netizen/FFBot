// /secure panel の「🔑 botの権限」: 各モジュールに必要なbotの権限と、ロールの位置が足りているかを調べる
// Discord APIは3回だけ(サーバー情報=ロール一覧+オーナー / botのメンバー情報 / チャンネル一覧)。チャンネルごとの上書きも計算する(permsim の計算を使う)
// once(lib/memo.js)を渡すと、一覧のほかの欄(権限スキャン・各モジュールの1行)と、取得・設定の読み込みを共有する
import { direct, getJson } from "../../lib/memo.js";
import { basePerms, channelPerms } from "../permsim/core.js";
import { loadSecure } from "./store.js";
import { loadTc } from "../ticket/config.js";
import { loadVc } from "../verify/config.js";
import { loadLc, bitsOf } from "../lockdown/config.js";
import { loadHc, actionOf } from "../honeypot/config.js";
import { loadBg } from "../botgroup/config.js";
import { loadWc, actionOf as warnActionOf } from "../warn/config.js";
import { loadAn } from "../antinuke/config.js";
import { loadJg, actionOf as jgActionOf } from "../joingate/config.js";
import { loadJr } from "../joinraid/config.js";
import { loadRg, guarding } from "../roleguard/config.js";

const b = (n) => 1n << BigInt(n);
const NAMES = [
  [b(10), "チャンネルを見る"],
  [b(11), "メッセージを送信"],
  [b(14), "埋め込みリンク"],
  [b(15), "ファイルを添付"],
  [b(16), "メッセージ履歴を読む"],
  [b(4), "チャンネルの管理"],
  [b(28), "ロールの管理"],
  [b(13), "メッセージの管理"],
  [b(6), "リアクションの追加"],
  [b(35), "公開スレッドの作成"],
  [b(36), "プライベートスレッドの作成"],
  [b(38), "スレッドでメッセージを送信"],
  [b(20), "ボイスに接続"],
  [b(1), "メンバーをキック"],
  [b(2), "メンバーをBAN"],
  [b(40), "メンバーをタイムアウト"],
  [b(7), "監査ログを表示"],
  [b(5), "サーバーの管理"],
];
const [VIEW, SEND, EMBED, ATTACH, HISTORY, MANAGE_CHANNELS, MANAGE_ROLES, MANAGE_MESSAGES] = NAMES.map(([bit]) => bit);
const POST = VIEW | SEND | EMBED;
const VIEW_AUDIT_LOG = b(7);
const MANAGE_GUILD = b(5);
const ACTION_BIT = { ban: b(2), kick: b(1), timeout: b(40), delete: 0n };

const missing = (have, need) => NAMES.filter(([bit]) => (need & bit) === bit && (have & bit) !== bit).map(([, n]) => `「${n}」`);

// 各モジュールで必要なもの: guild(サーバー全体の権限)・channels([チャンネルID, 権限])・roles(botより下にあるべきロール)
async function requirements(env, gid, once) {
  const [sec, tc, vc, lc, hc, bg, wc, an, jg, jr, rg] = await Promise.all([loadSecure, loadTc, loadVc, loadLc, loadHc, loadBg, loadWc, loadAn, loadJg, loadJr, loadRg].map((load) => once(load, env, gid)));
  return [
    ...(sec.logChannelId ? [{ emoji: "📝", name: "セキュリティログ", guild: 0n, channels: [[sec.logChannelId, POST]] }] : []),
    {
      emoji: "🎫",
      name: "チケット",
      guild: MANAGE_CHANNELS | MANAGE_ROLES | POST | ATTACH | HISTORY,
      channels: [...(tc.logChannelId ? [[tc.logChannelId, POST | ATTACH | HISTORY]] : []), ...tc.posts.map((p) => [p.c, POST])],
    },
    {
      emoji: "🔐",
      name: "認証",
      guild: MANAGE_ROLES | POST,
      channels: vc.channelId ? [[vc.channelId, POST]] : [],
      roles: [...vc.verifiedRoles, vc.unverifiedRole].filter(Boolean),
    },
    { emoji: "🚨", name: "ロックダウン", guild: MANAGE_ROLES | VIEW | bitsOf(lc) | (lc.announce ? POST : 0n) },
    {
      emoji: "🍯",
      name: "ハニーポット",
      // 偽装でチャンネル名を変えるなら「チャンネルの管理」も
      guild: MANAGE_ROLES | MANAGE_MESSAGES | POST | (ACTION_BIT[actionOf(hc.action).kind] ?? 0n) | (hc.decoyRename ? MANAGE_CHANNELS : 0n),
      channels: hc.channels.map((id) => [id, POST | HISTORY | MANAGE_MESSAGES | (hc.decoyRename ? MANAGE_CHANNELS : 0n)]),
    },
    { emoji: "🔍", name: "権限スキャン(権限を外す)", guild: MANAGE_ROLES },
    ...(bg.roleId ? [{ emoji: "🤖", name: "Botグループ", guild: MANAGE_ROLES, roles: [bg.roleId] }] : []),
    {
      emoji: "⚠️",
      name: "警告",
      // 自動処分に設定した処分の権限。警告文はコマンドを使ったチャンネルに出すので、チャンネルごとには調べない
      // 異議申し立てがオンなら、申し立てのチャンネルを作る・申し立て中ロールを付ける・タイムアウトを解除し直す権限も
      guild: wc.steps.reduce(
        (p, s) => p | (ACTION_BIT[warnActionOf(s.action)?.kind] ?? 0n),
        (wc.post ? POST : 0n) | (wc.appeal && wc.appealRoleId ? MANAGE_CHANNELS | MANAGE_ROLES | ACTION_BIT.timeout | POST : 0n)
      ),
      channels: wc.logChannelId ? [[wc.logChannelId, POST]] : [],
      roles: wc.appeal && wc.appealRoleId ? [wc.appealRoleId] : [],
    },
    // Anti-Nuke: 監査ログのイベントを受け取るのに「監査ログを表示」、隔離にロールの管理・タイムアウト
    ...(an.enabled
      ? [
          {
            emoji: "🛡️",
            name: "Anti-Nuke",
            guild: VIEW_AUDIT_LOG | (an.qkinds.length || an.qRoleId ? MANAGE_ROLES | (an.timeoutSec ? ACTION_BIT.timeout : 0n) : 0n),
            channels: an.logChannelId ? [[an.logChannelId, POST]] : [],
            roles: an.qRoleId ? [an.qRoleId] : [],
          },
        ]
      : []),
    // Join Gate: 対応(タイムアウト・キック)の権限 / Anti-Join Raid: 招待の一時停止に「サーバーの管理」
    ...(jg.enabled ? [{ emoji: "🚪", name: "Join Gate", guild: ACTION_BIT[jgActionOf(jg.action).kind] ?? 0n, channels: jg.logChannelId ? [[jg.logChannelId, POST]] : [] }] : []),
    ...(jr.enabled
      ? [{ emoji: "🌊", name: "Anti-Join Raid", guild: jr.responses.includes("invites") ? MANAGE_GUILD : 0n, channels: jr.logChannelId ? [[jr.logChannelId, POST]] : [] }]
      : []),
    // ロール保護: 監査ログのイベントを受け取るのに「監査ログを表示」、外すのに「ロールの管理」と、保護するロールより上の bot のロール
    // (管理者権限のロールの位置は、ロール保護のパネルで確かめる)
    ...(rg.enabled && guarding(rg) ? [{ emoji: "👑", name: "ロール保護", guild: VIEW_AUDIT_LOG | MANAGE_ROLES, roles: rg.roles }] : []),
  ];
}

// { ok, text }(text は一覧の欄に出す文)
export async function permCheck(env, gid, once = direct) {
  const me = env.DISCORD_APP_ID;
  const res = await Promise.all([`/guilds/${gid}`, `/guilds/${gid}/members/${me}`, `/guilds/${gid}/channels`].map((path) => once(getJson, env, path)));
  const bad = res.find((r) => !r.ok);
  if (bad) return { ok: false, text: `⚠️ 確認できませんでした(${bad.status})` };
  const [guild, member, channels] = res.map((r) => r.data);
  const base = basePerms(guild.roles, gid, member.roles, guild.owner_id === me);
  const roles = new Map(guild.roles.map((r) => [r.id, r]));
  const top = Math.max(0, ...member.roles.map((id) => roles.get(id)?.position ?? 0));
  const byId = new Map(channels.map((c) => [c.id, c]));

  const lines = [];
  let ok = true;
  for (const m of await requirements(env, gid, once)) {
    const problems = [];
    const g = missing(base, m.guild);
    if (g.length) problems.push(`サーバー全体で ${g.join("")} がない`);
    for (const [id, need] of m.channels ?? []) {
      const ch = byId.get(id);
      if (!ch) {
        problems.push(`<#${id}> が見つからない`);
        continue;
      }
      const c = missing(channelPerms(base, ch, gid, member.roles, me), need);
      // サーバー全体で足りないものは上で出しているので、チャンネルで減らされているものだけ出す
      const extra = c.filter((n) => !g.includes(n));
      if (extra.length) problems.push(`<#${id}> で ${extra.join("")} がない`);
    }
    for (const id of m.roles ?? []) {
      const r = roles.get(id);
      if (!r) problems.push(`<@&${id}> が見つからない`);
      else if (r.position >= top) problems.push(`<@&${id}> がbotのロールより上にある`);
    }
    if (problems.length) ok = false;
    lines.push(`${m.emoji} ${m.name}: ${problems.length ? `⚠️ ${problems.join(" / ")}` : "✅"}`);
  }
  if (!ok) lines.push("→ サーバー設定でbotのロールに権限を足す・ロールを上に移動するか、Workerのトップページの招待リンクで招待し直してください。");
  let text = lines.join("\n");
  if (text.length > 1024) text = `${text.slice(0, 1020)}…`;
  return { ok, text };
}

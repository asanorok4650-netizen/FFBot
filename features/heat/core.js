// 荒らし対策(Heat)の処罰とレポート(Gateway から転送された HEAT / HEAT_REPORT)
// Heat の計算は Gateway(Render)のメモリで行う(score.js)。Worker に届くのは、処罰ラインやレポートラインを超えたときだけ
// Discord APIは、処罰1回で多くて 2 + 削除(チャンネルごとに1回、最大5)+ 処罰 1 + ログ 1(警告を選んだときは警告の分も)
import { dc, send } from "../../lib/discord.js";
import { isStaff } from "../../lib/roles.js";
import { secureLog } from "../secure/store.js";
import { issueWarning } from "../warn/core.js";
import { loadHeat, actionOf } from "./config.js";
import { partsText } from "./score.js";

const SOURCE = "荒らし対策(Heat)";
const MAX_DELETE_CHANNELS = 5;

// 処罰・レポートの送り先: 設定のログチャンネル → なければセキュリティログ
export async function heatLog(env, gid, cfg, embed) {
  if (!cfg.logChannelId) return secureLog(env, gid, embed);
  const r = await send(env, cfg.logChannelId, { embeds: [{ ...embed, timestamp: new Date().toISOString() }], allowed_mentions: { parse: [] } }).catch(() => null);
  if (r?.ok) return true;
  // ログチャンネルが消された・権限がないときは、セキュリティログに出す
  return secureLog(env, gid, { ...embed, footer: { text: `⚠️ 荒らし対策のログチャンネルに送れませんでした(${r?.status ?? "エラー"})` } });
}

// 処罰する。成功なら null、失敗なら HTTPステータス
async function punish(env, gid, uid, a, audit) {
  const headers = { "X-Audit-Log-Reason": encodeURIComponent(audit.slice(0, 400)) };
  let r;
  if (a.kind === "ban") r = await dc(env, `/guilds/${gid}/bans/${uid}`, { method: "PUT", headers, body: JSON.stringify({ delete_message_seconds: a.sec }) });
  else if (a.kind === "kick") r = await dc(env, `/guilds/${gid}/members/${uid}`, { method: "DELETE", headers });
  else if (a.kind === "timeout")
    r = await dc(env, `/guilds/${gid}/members/${uid}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ communication_disabled_until: new Date(Date.now() + a.sec * 1000).toISOString() }),
    });
  else return null;
  return r.ok ? null : r.status;
}

// 直近の投稿を消す(チャンネルごとに1回。2件以上は一括削除)。{ deleted, failed } を返す
async function deleteMessages(env, messages, audit) {
  const byCh = new Map();
  for (const x of messages ?? []) {
    if (!/^\d{15,25}$/.test(x?.c ?? "") || !/^\d{15,25}$/.test(x?.m ?? "")) continue;
    if (!byCh.has(x.c)) byCh.set(x.c, []);
    byCh.get(x.c).push(x.m);
  }
  const headers = { "X-Audit-Log-Reason": encodeURIComponent(audit.slice(0, 400)) };
  let deleted = 0;
  let failed = 0;
  for (const [ch, ids] of [...byCh].slice(0, MAX_DELETE_CHANNELS)) {
    const list = [...new Set(ids)].slice(-100);
    const r =
      list.length === 1
        ? await dc(env, `/channels/${ch}/messages/${list[0]}`, { method: "DELETE", headers })
        : await dc(env, `/channels/${ch}/messages/bulk-delete`, { method: "POST", headers, body: JSON.stringify({ messages: list }) });
    if (r.ok || r.status === 404) deleted += list.length;
    else failed += list.length;
  }
  return { deleted, failed };
}

// event: { type: "HEAT", guild_id, user_id, roles, heat, parts: { 要素: 点 }, line, messages: [{ c: チャンネル, m: メッセージ }] }
export async function handleHeat(event, env) {
  const gid = event.guild_id;
  const uid = event.user_id;
  if (!/^\d{15,25}$/.test(gid ?? "") || !/^\d{15,25}$/.test(uid ?? "") || uid === env.DISCORD_APP_ID) return;
  const cfg = await loadHeat(env, gid);
  if (!cfg.enabled) return;
  const roles = Array.isArray(event.roles) ? event.roles : [];
  if (roles.some((r) => cfg.exemptRoles.includes(r))) return;

  const gr = await dc(env, `/guilds/${gid}`);
  if (!gr.ok) return console.error(`heat: guild ${gid} の情報を取得できませんでした (${gr.status})`);
  const guild = await gr.json();
  if (isStaff(guild, uid, roles)) return; // 管理者・「サーバーの管理」を持つ人・オーナーは処罰しない

  const heat = Math.round(Number(event.heat) || 0);
  const why = partsText(event.parts, 4);
  const audit = `${SOURCE}: Heat ${heat} — ${why}`;
  const a = actionOf(cfg.action);

  const del = await deleteMessages(env, event.messages, audit);

  let result;
  let failed = null;
  if (a.kind === "warn") {
    try {
      const w = await issueWarning(env, {
        gid,
        channelId: null,
        moderator: { id: env.DISCORD_APP_ID, username: SOURCE },
        user: { id: uid },
        inGuild: true,
        reason: `${SOURCE}: Heat ${heat}(${why})`,
        points: a.points,
        source: SOURCE,
        guildName: guild.name,
      });
      failed = w.failed;
      result = `警告 #${w.id}(+${a.points}点 → Lv.${w.level})${w.step ? ` / 自動処分: ${w.actionText}` : ""}`;
    } catch (e) {
      failed = "警告を記録できません";
      result = `警告 → ⚠️ 記録できませんでした(${e.message})。D1のマイグレーション 007-warn.sql を確認してください`;
    }
  } else {
    failed = await punish(env, gid, uid, a, audit);
    result = `${a.label}${failed ? ` → ⚠️ 失敗(${failed})。botの権限と、botのロールが相手より上にあるか確認してください` : ""}`;
  }

  await heatLog(env, gid, cfg, {
    title: failed ? "⚠️ 荒らし対策: 処罰に失敗" : "🔥 荒らし対策: 処罰",
    description: [
      `<@${uid}>(${uid})の Heat が処罰ライン(${Math.round(Number(event.line) || 0)})を超えました。`,
      `**Heat:** ${heat}`,
      `**内訳:** ${why}`,
      `**処罰:** ${result}`,
      `**投稿の削除:** ${del.deleted}件${del.failed ? ` / ⚠️ ${del.failed}件は消せませんでした(botの「メッセージの管理」権限を確認してください)` : ""}`,
    ].join("\n"),
    color: failed ? 0xed4245 : 0xe67e22,
  });
}

// event: { type: "HEAT_REPORT", guild_id, report(レポートライン), punish(処罰ライン),
//          users: [{ id, heat(いま), peak(ラインを超えたときの最高), parts, ch(最後に発言したチャンネル), punished(このあいだに処罰した) }] }
export async function handleReport(event, env) {
  const gid = event.guild_id;
  if (!/^\d{15,25}$/.test(gid ?? "") || !Array.isArray(event.users) || !event.users.length) return;
  const cfg = await loadHeat(env, gid);
  if (!cfg.enabled) return;
  const punishLine = Math.round(Number(event.punish) || 0);
  const lines = event.users
    .filter((u) => /^\d{15,25}$/.test(u?.id ?? ""))
    .slice(0, 10)
    .map((u, n) => {
      const heat = Math.round(Number(u.heat) || 0);
      const peak = Math.max(heat, Math.round(Number(u.peak) || 0));
      const ch = /^\d{15,25}$/.test(u.ch ?? "") ? ` / <#${u.ch}>` : "";
      const state = u.punished ? "🔥 処罰済み" : `いま ${heat}(処罰まで あと${Math.max(0, punishLine - heat)})`;
      return `**${n + 1}.** <@${u.id}> — 最高 **${peak}** / ${state}${ch}\n　${partsText(u.parts, 3)}`;
    });
  if (!lines.length) return;
  await heatLog(env, gid, cfg, {
    title: "📊 荒らし対策: Heat の高い人",
    description: [`レポートライン(${Math.round(Number(event.report) || 0)})を超えた人がいます。Heat の最高値が高い順です(処罰ライン ${punishLine})。`, "", ...lines].join("\n").slice(0, 4000),
    color: 0xf0b232,
    footer: { text: "Heat は時間で減ります。処罰ラインを超えると自動で処罰します。" },
  });
}

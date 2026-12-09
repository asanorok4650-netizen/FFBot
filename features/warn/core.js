// 警告の実行と取り消し(/warn・右クリック・パネル・ログのボタンで共通)
// 警告: 記録(D1)→ 警告文(チャンネル・DM)→ レベルに応じた自動処分 → 記録(ログ)の順。DMは処分(キック・BAN)の前に送る(あとからでは届かないため)
// Discord APIは多くて6回(DMの宛先 1 + サーバー名 1 + DM 1 + チャンネル 1 + 処分 1 + ログ 1)。警告時の自動再認証が動くと、さらに最大 約11回
import { dc, send } from "../../lib/discord.js";
import { loadSecure } from "../secure/store.js";
import { loadWc, sinceOf, stepFor, nextStep, warningMessage } from "./config.js";
import { addWarning, levelOf, revokeWarnings } from "./store.js";
import { autoReverify } from "../verify/reverify.js";

const ADMIN = 1n << 3n;
const MODERATE = 1n << 40n; // メンバーをタイムアウト(モデレーター向けの権限として使う)
const GREY = 0x99aab5;

// 警告できる人: 管理者と、警告できるロール(設定の warnRoles)を持つ人。ロールを指定していなければ「メンバーをタイムアウト」を持つ人
// (コマンドの表示は「メンバーをタイムアウト」を持つ人。ロールの人にも表示するには、サーバー設定 → 連携サービス でロールを許可する)
export function canWarn(i, cfg) {
  const p = BigInt(i.member?.permissions ?? 0);
  if ((p & ADMIN) !== 0n) return true;
  if (cfg.warnRoles?.length) return (i.member?.roles ?? []).some((r) => cfg.warnRoles.includes(r));
  return (p & MODERATE) !== 0n;
}
export const noPerm = (cfg) =>
  cfg.warnRoles?.length
    ? `警告できるのは、${cfg.warnRoles.map((r) => `<@&${r}>`).join(" ")} を持つ人と管理者だけです。`
    : "警告するには「メンバーをタイムアウト」か「管理者」の権限が必要です。";

// 警告できない相手なら理由の文、できるなら ""。member は Discord が渡すメンバー情報(サーバーにいないときは null)
export function targetProblem(i, user, member) {
  if (!user) return "相手が見つかりませんでした。";
  if (user.bot) return "botには警告できません。";
  if (user.id === i.member?.user?.id) return "自分には警告できません。";
  if (member?.permissions && (BigInt(member.permissions) & ADMIN) !== 0n) return "管理者には警告できません。";
  return "";
}

const reasonHeader = (text) => ({ "X-Audit-Log-Reason": encodeURIComponent(text.slice(0, 400)) });

// 処分する。成功なら null、失敗なら HTTPステータス
async function punish(env, gid, uid, a, audit) {
  const headers = reasonHeader(audit);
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

async function sendDm(env, uid, body) {
  const ch = await dc(env, "/users/@me/channels", { method: "POST", body: JSON.stringify({ recipient_id: uid }) });
  if (!ch.ok) return false;
  return (await send(env, (await ch.json()).id, body)).ok;
}

// 記録(ログ)の送信先: 警告の設定のログ → なければセキュリティログ
export const logChannelOf = async (env, gid, cfg) => cfg.logChannelId || (await loadSecure(env, gid)).logChannelId;

// ログのメッセージに付ける「取り消す」ボタン
const undoRow = (id) => [{ type: 1, components: [{ type: 2, style: 2, custom_id: `warn_undo:${id}`, label: "取り消す", emoji: { name: "↩️" } }] }];

// 警告文に付ける「異議を申し立てる」ボタン(異議申し立てがオンのとき。DMでも押せるよう、サーバーIDも入れる。appeal.js)
const appealRow = (cfg, gid, id) =>
  cfg.appeal && cfg.appealRoleId ? [{ type: 1, components: [{ type: 2, style: 2, custom_id: `warn_ap:${gid}:${id}`, label: "異議を申し立てる", emoji: { name: "🙋" } }] }] : [];

// 警告する。{ id, level, step(自動処分 or null), failed(処分の失敗ステータス or null), actionText, text(警告した人に見せる結果の文) } を返す
// p: { gid, channelId(警告文を出すチャンネル。null なら出さない), moderator: { id, username }, user: { id }, inGuild, reason, points, link?,
//      source?(自動の警告の出どころ。例「ハニーポット」), guildName?(分かっていればサーバー情報の取得を省く) }
export async function issueWarning(env, p) {
  const cfg = await loadWc(env, p.gid);
  const now = Date.now();
  const { id, level } = await addWarning(env, { guildId: p.gid, userId: p.user.id, moderatorId: p.moderator.id, reason: p.reason, points: p.points, link: p.link, createdAt: now }, sinceOf(cfg, now));
  const prev = level - p.points;
  const step = stepFor(cfg, prev, level);
  const next = nextStep(cfg, level);
  const w = {
    userId: p.user.id,
    level,
    points: p.points,
    reason: p.reason,
    action: step?.label ?? "",
    link: p.link,
    next: next ? `Lv.${next.at} で ${next.label}` : "",
  };

  // 本人へのDM(処分の前に)。サーバー名を入れるため、サーバー情報を1回取る
  let dm = null;
  if (cfg.dm) {
    let guildName = p.guildName;
    if (guildName == null) {
      const gr = await dc(env, `/guilds/${p.gid}`);
      guildName = gr.ok ? (await gr.json()).name : "";
    }
    dm = await sendDm(env, p.user.id, { ...warningMessage(cfg, { ...w, guildName }), content: undefined, allowed_mentions: { parse: [] }, components: appealRow(cfg, p.gid, id) }).catch(() => false);
  }

  // チャンネルに警告文
  const doPost = Boolean(cfg.post && p.channelId);
  let posted = null;
  if (doPost) posted = (await send(env, p.channelId, { ...warningMessage(cfg, w), components: appealRow(cfg, p.gid, id) }).catch(() => null))?.ok ?? false;

  // 自動処分
  let failed = null;
  if (step) failed = await punish(env, p.gid, p.user.id, step, `/warn: 警告レベル${level}で${step.label} — ${p.reason} (${p.moderator.username})`);
  const actionText = step ? `${step.label}${failed ? ` → ⚠️ 失敗(${failed})。botの権限と、botのロールが相手より上にあるか確認してください` : ""}` : "";

  // Web認証の記録がない認証済みの人(Web認証を入れる前に認証した人)なら、再認証を求める(認証の設定でオンのとき。verify/reverify.js)
  let reverified = null;
  const gone = step && !failed && (step.kind === "kick" || step.kind === "ban");
  if (p.inGuild && !gone) {
    reverified = await autoReverify(env, p.gid, p.user.id, { warningId: id, guildName: p.guildName }).catch((e) => {
      console.error(`warn: 自動再認証できませんでした(${e.message})`);
      return null;
    });
  }
  const reverifyText = reverified ? (reverified.ok ? "🔁 Web認証の記録がないため、再認証を求めました(認証用ロールを外し、DM で案内)。" : `⚠️ 自動再認証: ${reverified.text}`) : "";

  // 記録
  const logId = await logChannelOf(env, p.gid, cfg);
  let logged = null;
  if (logId) {
    const fields = [
      { name: "対象", value: `<@${p.user.id}>(${p.user.id})`, inline: true },
      { name: "警告レベル", value: `Lv.${level}(+${p.points}点)`, inline: true },
      { name: "警告した人", value: p.source ? `🤖 自動(${p.source})` : `<@${p.moderator.id}>`, inline: true },
      { name: "理由", value: p.reason.slice(0, 1000) },
    ];
    if (step) fields.push({ name: "自動処分", value: actionText });
    if (reverified) fields.push({ name: "再認証", value: reverifyText.slice(0, 1000) });
    if (p.link) fields.push({ name: "対象のメッセージ", value: p.link });
    fields.push({
      name: "通知",
      value: [doPost ? `チャンネル ${posted ? "✅" : "⚠️ 送れませんでした"}` : "", cfg.dm ? `DM ${dm ? "✅" : "⚠️ 送れませんでした(DMを受け付けていない可能性)"}` : ""].filter(Boolean).join(" / ") || "なし",
    });
    const r = await send(env, logId, {
      embeds: [{ title: `⚠️ 警告 #${id}`, color: failed ? 0xed4245 : 0xf0b232, fields, timestamp: new Date(now).toISOString() }],
      components: undoRow(id),
      allowed_mentions: { parse: [] },
    }).catch(() => null);
    logged = r?.ok ?? false;
  }

  const text = [
    `✅ <@${p.user.id}> に警告しました(#${id})。警告レベル **Lv.${level}**(+${p.points}点)`,
    p.inGuild ? "" : "ℹ️ この人はサーバーにいません(記録だけ残しました)。",
    step ? `自動処分: ${actionText}` : next ? `次の処分: Lv.${next.at} で ${next.label}` : "",
    reverifyText,
    doPost ? (posted ? "" : `⚠️ このチャンネルに警告文を出せませんでした。botの「メッセージを送信」「埋め込みリンク」権限を確認してください。`) : "",
    cfg.dm && !dm ? "⚠️ 本人にDMを送れませんでした(DMを受け付けていない可能性があります)。" : "",
    logId ? (logged ? "" : "⚠️ ログを送れませんでした。ログのチャンネルの権限を確認してください。") : "ℹ️ ログの送信先が未設定です(/secure panel の警告で設定できます)。",
  ]
    .filter(Boolean)
    .join("\n");
  return { id, level, step, failed, actionText, text };
}

// 取り消して、ログに記録する(パネルから)。取り消した件数を返す。自動処分(タイムアウトなど)は元に戻さない
export async function revokeAndLog(env, gid, uid, ids, by) {
  const n = await revokeWarnings(env, gid, ids, by.id);
  if (!n) return 0;
  const cfg = await loadWc(env, gid);
  const level = await levelOf(env, gid, uid, sinceOf(cfg));
  const logId = await logChannelOf(env, gid, cfg);
  if (logId) {
    await send(env, logId, {
      embeds: [
        {
          title: "↩️ 警告を取り消し",
          description: `<@${uid}> の警告 ${ids.map((x) => `#${x}`).join(" ")} を取り消しました(<@${by.id}>)。現在の警告レベル: Lv.${level}`,
          color: GREY,
          timestamp: new Date().toISOString(),
        },
      ],
      allowed_mentions: { parse: [] },
    }).catch(() => {});
  }
  return n;
}

// ログの「取り消す」ボタン: ログのメッセージを「取り消し済み」に書き換える(ボタンは外す)。押した人に見せる文か、書き換えた内容 { message } を返す
export async function revokeFromLog(i, env, id) {
  const gid = i.guild_id;
  const by = i.member.user;
  if (!(await revokeWarnings(env, gid, [id], by.id))) return { text: "この警告はすでに取り消されているか、見つかりませんでした。" };
  const cfg = await loadWc(env, gid);
  const old = i.message?.embeds?.[0] ?? { title: `⚠️ 警告 #${id}` };
  const uid = (old.fields ?? []).find((f) => f.name === "対象")?.value?.match(/\d{15,25}/)?.[0];
  const level = uid ? await levelOf(env, gid, uid, sinceOf(cfg)) : null;
  const note = `<@${by.id}> が <t:${Math.floor(Date.now() / 1000)}:f> に取り消し${level == null ? "" : `(現在の警告レベル: Lv.${level})`}。自動処分は元に戻していません。`;
  return {
    message: {
      embeds: [{ ...old, title: `${old.title}(取り消し済み)`, color: GREY, fields: [...(old.fields ?? []), { name: "取り消し", value: note }] }],
      components: [],
      allowed_mentions: { parse: [] },
    },
  };
}

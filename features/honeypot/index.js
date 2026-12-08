// ハニーポット(/secure panel のハニーポット): 書き込んではいけないチャンネルに投稿した人を、自動で処分する
// Gateway(Render)が、ハニーポットのチャンネルへの投稿だけを HONEYPOT として転送する(本文は読まない)
// 設定は /secure panel のハニーポットの編集パネル(panel.js)で行う。このモジュールにスラッシュコマンドはない
//
// 投稿は設定で削除するか残すかを選べる(削除は毎回)。処分(BAN / キック / タイムアウト)・DM・ログ・カウンターは、同じ人の連投では1分に1回だけ
import { dc, send } from "../../lib/discord.js";
import { reply } from "../../lib/interactions.js";
import { secureLog } from "../secure/store.js";
import { loadHc, channelIndex, actionOf, actionName, warningMessage } from "./config.js";
import { addCaught } from "./store.js";
import { issueWarning } from "../warn/core.js";
import { handlePanel } from "./panel.js";

export const prefix = "honeypot_";
export const key = "honeypot"; // /internal/targets での名前(command がないため)

const ADMIN = 1n << 3n;
const MANAGE_GUILD = 1n << 5n;

// Gateway(Render)が転送前の絞り込みに使う一覧: { channelIds: [...] }
export async function gatewayTargets(env) {
  return { channelIds: Object.keys(await channelIndex(env)) };
}

export async function handleComponent(i, env, ctx) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  return handlePanel(i, env, ctx);
}

// 管理者・「サーバーの管理」を持つ人・オーナーか(サーバー情報にロール一覧とオーナーIDが両方入っている)
function isStaff(guild, uid, roleIds) {
  if (guild.owner_id === uid) return true;
  const roles = new Map((guild.roles ?? []).map((r) => [r.id, BigInt(r.permissions)]));
  let p = roles.get(guild.id) ?? 0n;
  for (const id of roleIds) p |= roles.get(id) ?? 0n;
  return (p & (ADMIN | MANAGE_GUILD)) !== 0n;
}

// 監査ログの理由(チャンネル名を取るとDiscord APIを1回余分に使うので、IDにする)
const reasonOf = (channelId) => encodeURIComponent(`ハニーポット(チャンネル ${channelId})への投稿`);

// 処分する。成功なら null、失敗なら HTTPステータス
async function punish(env, gid, uid, cfg, channelId) {
  const a = actionOf(cfg.action);
  const headers = { "X-Audit-Log-Reason": reasonOf(channelId) };
  let r;
  if (a.kind === "ban") {
    r = await dc(env, `/guilds/${gid}/bans/${uid}`, { method: "PUT", headers, body: JSON.stringify({ delete_message_seconds: a.sec }) });
  } else if (a.kind === "kick") {
    r = await dc(env, `/guilds/${gid}/members/${uid}`, { method: "DELETE", headers });
  } else if (a.kind === "timeout") {
    r = await dc(env, `/guilds/${gid}/members/${uid}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ communication_disabled_until: new Date(Date.now() + a.sec * 1000).toISOString() }),
    });
  } else {
    return null;
  }
  return r.ok ? null : r.status;
}

// 処分の前に理由をDMで送る(DMを受け付けていない人には届かないが、処分は続ける)
async function notify(env, uid, guildName, cfg) {
  const ch = await dc(env, "/users/@me/channels", { method: "POST", body: JSON.stringify({ recipient_id: uid }) });
  if (!ch.ok) return false;
  const r = await send(env, (await ch.json()).id, {
    content: `**${guildName}** の、書き込んではいけないチャンネル(荒らし・スパム対策用)に投稿したため、${actionName(cfg)}されました。\n誤りの場合は、サーバーの管理者に連絡してください。`,
    allowed_mentions: { parse: [] },
  });
  return r.ok;
}

// 捕まえた数を1増やし、カウンターがオンなら警告文の数字を書き換える(D1が未準備なら何もしない)
async function countUp(env, gid, channelId, cfg) {
  try {
    const row = await addCaught(env, gid, channelId);
    if (cfg.counter && row?.message_id) {
      await dc(env, `/channels/${channelId}/messages/${row.message_id}`, { method: "PATCH", body: JSON.stringify(warningMessage(cfg, row.caught)) });
    }
  } catch (e) {
    console.error(`honeypot: カウンターを更新できませんでした(${e.message})`);
  }
}

// event: { type: "HONEYPOT", guild_id, channel_id, message_id, author_id, roles }
export async function handleGatewayEvent(event, env) {
  if (event.type !== "HONEYPOT" || !event.guild_id || !event.author_id) return;
  const gid = event.guild_id;
  const uid = event.author_id;
  const cfg = await loadHc(env, gid);
  if (!cfg.channels.includes(event.channel_id)) return;
  const roles = event.roles ?? [];
  if (roles.some((r) => cfg.exemptRoles.includes(r))) return;
  if (uid === env.DISCORD_APP_ID) return;

  // 投稿は(削除する設定なら)毎回消す
  const deletePost = () =>
    cfg.deleteMessage
      ? dc(env, `/channels/${event.channel_id}/messages/${event.message_id}`, { method: "DELETE", headers: { "X-Audit-Log-Reason": reasonOf(event.channel_id) } })
      : null;

  // 連投: 処分・DM・ログは1分に1回だけ(KVは原子的ではないので、ほぼ同時の数件は重なることがある)。
  // 記録があるのは、1分以内に管理者でないと確かめて処分した人だけなので、サーバー情報は取り直さずに投稿を消すだけにする(連投の数だけ取得しないため)
  const hitKey = `honeypot:hit:${gid}:${uid}`;
  if (await env.KV.get(hitKey)) {
    await deletePost();
    return;
  }

  const gr = await dc(env, `/guilds/${gid}`);
  const guild = gr.ok ? await gr.json() : null;
  if (!guild) return console.error(`honeypot: guild ${gid} の情報を取得できませんでした (${gr.status})`);
  if (isStaff(guild, uid, roles)) return; // 管理者が試しに書き込んだときなど

  const del = await deletePost();
  await env.KV.put(hitKey, "1", { expirationTtl: 60 });

  const a = actionOf(cfg.action);
  // 警告の加算: 警告として記録し、DM・処分は警告の設定(自動処分)に任せる(ハニーポットのDMは送らない)
  let warned = null;
  if (a.kind === "warn") {
    try {
      warned = await issueWarning(env, {
        gid,
        channelId: null, // ハニーポットのチャンネルには警告文を出さない
        moderator: { id: env.DISCORD_APP_ID, username: "ハニーポット" },
        user: { id: uid },
        inGuild: true,
        reason: `ハニーポット(<#${event.channel_id}>)への投稿`,
        points: a.points,
        link: del === null ? `https://discord.com/channels/${gid}/${event.channel_id}/${event.message_id}` : undefined,
        source: "ハニーポット",
        guildName: guild.name,
      });
    } catch (e) {
      console.error(`honeypot: 警告を記録できませんでした(${e.message})`);
      warned = { error: e.message };
    }
  }
  const dmSent = cfg.dm && a.kind !== "delete" && a.kind !== "warn" ? await notify(env, uid, guild.name, cfg).catch(() => false) : null;
  const failed = warned ? (warned.error ? "警告を記録できません。D1のマイグレーション 007-warn.sql を確認してください" : warned.failed) : await punish(env, gid, uid, cfg, event.channel_id);
  if (!failed) await countUp(env, gid, event.channel_id, cfg);

  await secureLog(env, gid, {
    title: failed ? "⚠️ ハニーポット: 処分に失敗" : "🍯 ハニーポット",
    description: [
      `<@${uid}>(${uid})が <#${event.channel_id}> に投稿しました`,
      warned && !warned.error
        ? `処分: 警告 #${warned.id}(+${a.points}点 → Lv.${warned.level})${warned.step ? ` / 自動処分: ${warned.actionText}` : ""}`
        : `処分: ${a.label}${failed ? ` → 失敗(${failed})${warned ? "" : "。botの権限(BAN・キック・タイムアウト)と、botのロールが相手より上にあるか確認してください"}` : ""}`,
      del === null
        ? `投稿: 残しています(https://discord.com/channels/${gid}/${event.channel_id}/${event.message_id})`
        : `投稿の削除: ${del.ok || del.status === 404 ? "済み" : `失敗(${del.status})。botの「メッセージの管理」権限を確認してください`}`,
      dmSent === null ? "" : `DM: ${dmSent ? "送信済み" : "送れませんでした(DMを受け付けていない可能性)"}`,
    ]
      .filter(Boolean)
      .join("\n"),
    color: failed ? 0xed4245 : 0xf0b232,
  });
}

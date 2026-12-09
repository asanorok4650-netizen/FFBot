// Anti-Nuke の事件の処理(Gateway から転送された NUKE / NUKE_MORE)
// 数えるのは Gateway(gateway/antinuke.js)。Worker に届くのは、しきい値を超えたとき(NUKE)と、その後の同じ人の操作(NUKE_MORE)だけ
// NUKE: D1 に事件と操作を保存 → 操作した人と bot のロールの位置を調べる → ログに1通 → オーナーに DM(設定)
//   Discord API は、サーバー情報 1 + 操作した人 1 + bot 1 + ログ 1 + DM 2 = 6回
// NUKE_MORE: 操作を足して、ログを書き換える(Discord API 1回)
import { dc, send } from "../../lib/discord.js";
import { loadSecure } from "../secure/store.js";
import { loadAn } from "./config.js";
import { KINDS, A } from "./rules.js";
import { createIncident, getIncident, addActions, listActions, setLogMessage, setInfo, deleteIncident } from "./store.js";

const KEY_RE = /^\d{15,25}-\d{15,25}-\d{10,16}$/;
const MAX_TARGETS = 20;

const clean = (s) => String(s ?? "").replace(/[`*_~|\\<>@#]/g, "").slice(0, 60) || "(名前なし)";
const changeOf = (a, key) => (a.changes ?? []).find((c) => c.key === key);
const nameOf = (a) => a.snap?.name ?? changeOf(a, "name")?.old_value ?? changeOf(a, "name")?.new_value;

// 操作1件を1行にする
export function describe(a) {
  const t = a.target;
  switch (a.type) {
    case A.CHANNEL_DELETE:
      return `🗑️ チャンネルを削除: #${clean(nameOf(a))}`;
    case A.CHANNEL_CREATE:
      return `➕ チャンネルを作成: <#${t}>`;
    case A.CHANNEL_UPDATE:
      return `✏️ チャンネルを変更: <#${t}>`;
    case A.OVERWRITE_CREATE:
    case A.OVERWRITE_UPDATE:
    case A.OVERWRITE_DELETE:
      return `🔧 チャンネルの権限を変更: <#${t}>`;
    case A.ROLE_DELETE:
      return `🗑️ ロールを削除: @${clean(nameOf(a))}`;
    case A.ROLE_CREATE:
      return `➕ ロールを作成: <@&${t}>${a.kinds?.includes("danger") ? "(危険な権限つき)" : ""}`;
    case A.ROLE_UPDATE:
      return `✏️ ロールを変更: <@&${t}>${a.kinds?.includes("danger") ? "(危険な権限を追加)" : ""}`;
    case A.MEMBER_ROLE_UPDATE: {
      const add = (changeOf(a, "$add")?.new_value ?? []).map((r) => `<@&${r.id}>`).join(" ");
      const rem = (changeOf(a, "$remove")?.new_value ?? []).map((r) => `<@&${r.id}>`).join(" ");
      return `👤 <@${t}> のロール: ${add ? `+${add}` : ""}${rem ? ` -${rem}` : ""}`;
    }
    case A.MEMBER_UPDATE:
      return `👤 <@${t}> を変更`;
    case A.MEMBER_BAN_ADD:
      return `🔨 BAN: <@${t}>`;
    case A.MEMBER_BAN_REMOVE:
      return `🔓 BAN を解除: <@${t}>`;
    case A.MEMBER_KICK:
      return `👢 キック: <@${t}>`;
    case A.MEMBER_PRUNE:
      return `🧹 一括削除: ${Number(a.options?.members_removed) || "?"}人(${Number(a.options?.delete_member_days) || "?"}日以上の不在)`;
    case A.WEBHOOK_CREATE:
      return `🪝 Webhook を作成: ${clean(nameOf(a))}`;
    case A.WEBHOOK_DELETE:
      return `🪝 Webhook を削除: ${clean(nameOf(a))}`;
    case A.WEBHOOK_UPDATE:
      return `🪝 Webhook を変更: ${clean(nameOf(a))}`;
    case A.BOT_ADD:
      return `🤖 bot を追加: <@${t}>`;
    case A.GUILD_UPDATE:
      return `⚙️ サーバー設定を変更: ${(a.changes ?? []).map((c) => clean(c.key)).join("・") || "?"}`;
    default:
      return `・操作(種類 ${a.type})`;
  }
}

// 事件のログの埋め込み(事件の情報 + 保存した操作の一覧から作る。NUKE_MORE のたびに作り直す)
export function incidentEmbed(inc, actions) {
  const info = inc.info ?? {};
  const counts = {};
  for (const a of actions) for (const k of a.kinds ?? []) counts[k] = (counts[k] ?? 0) + 1;
  const lines = [
    `**操作した人:** <@${inc.executor}>(${inc.executor})${info.bot ? " 🤖 bot" : ""}`,
    `**検知:** ${KINDS[inc.kind]?.label ?? inc.kind} が ${info.count ?? "?"}件${info.window ? ` / ${info.window}秒以内` : ""}`,
    `**記録した操作:** ${actions.length}件`,
  ];
  if (info.above?.length) lines.push(`⚠️ この人は bot より上のロール ${info.above.map((id) => `<@&${id}>`).join(" ")} を持っています。オーナーがロールを外すか、bot のロールを上に移動してください。`);
  if (info.owner) lines.push(`オーナー: <@${info.owner}>`);
  const shown = actions.slice(0, MAX_TARGETS).map(describe);
  let list = shown.join("\n");
  if (actions.length > MAX_TARGETS) list += `\n…ほか ${actions.length - MAX_TARGETS}件`;
  return {
    title: "🛡️ Anti-Nuke: 不審な管理操作を検知しました",
    description: lines.join("\n").slice(0, 2000),
    color: 0xed4245,
    fields: [
      { name: "種類ごとの件数", value: Object.entries(counts).map(([k, n]) => `${KINDS[k]?.label ?? k}: ${n}`).join("\n").slice(0, 1024) || "なし" },
      { name: "操作", value: list.slice(0, 1024) || "なし" },
    ],
    footer: { text: `事件 ${inc.id}` },
    timestamp: new Date(inc.created_at).toISOString(),
  };
}

// 送り先: 設定のログチャンネル → セキュリティログ。{ channel, message } か null
async function postLog(env, gid, cfg, embed) {
  const targets = [cfg.logChannelId, (await loadSecure(env, gid)).logChannelId].filter(Boolean);
  for (const ch of [...new Set(targets)]) {
    const r = await send(env, ch, { embeds: [embed], allowed_mentions: { parse: [] } }).catch(() => null);
    if (r?.ok) return { channel: ch, message: (await r.json()).id };
    console.warn(`antinuke: guild ${gid} のログ ${ch} に送れませんでした (${r?.status ?? "エラー"})`);
  }
  return null;
}

async function dmOwner(env, owner, guildName, embed) {
  const ch = await dc(env, "/users/@me/channels", { method: "POST", body: JSON.stringify({ recipient_id: owner }) });
  if (!ch.ok) return false;
  const { id } = await ch.json();
  const r = await send(env, id, { content: `**${clean(guildName)}** で不審な管理操作がありました。`, embeds: [embed], allowed_mentions: { parse: [] } });
  return r.ok;
}

const getJson = async (env, path) => {
  const r = await dc(env, path);
  return r.ok ? r.json() : null;
};

export async function handleNuke(ev, env) {
  const gid = ev.guild_id;
  if (!KEY_RE.test(ev.key ?? "") || !ev.key.startsWith(`${gid}-${ev.executor}-`)) return;
  const cfg = await loadAn(env, gid);
  if (!cfg.enabled) return;

  const inc = { id: ev.key, guild_id: gid, executor: ev.executor, kind: KINDS[ev.kind] ? ev.kind : "chDel", created_at: Date.now(), info: { count: Number(ev.count) || null, window: cfg.window } };
  // 先に保存する(3秒後に届く NUKE_MORE が、Discord API を待っている間に来ても足せるように)
  // 同じ事件が2回届いたら(Gateway の送り直し)、2回目は何もしない
  if (!(await createIncident(env, { id: inc.id, guildId: gid, executor: inc.executor, kind: inc.kind, info: inc.info, createdAt: inc.created_at }))) return;
  await addActions(env, inc.id, gid, ev.actions);

  const [guild, member, me] = await Promise.all([
    getJson(env, `/guilds/${gid}`),
    getJson(env, `/guilds/${gid}/members/${ev.executor}`),
    getJson(env, `/guilds/${gid}/members/${env.DISCORD_APP_ID}`),
  ]);
  // オーナー・信頼するユーザーは Gateway が数えないが、設定を変えた直後のずれに備えてここでも除く
  if (guild?.owner_id === ev.executor || cfg.trusted.includes(ev.executor)) return deleteIncident(env, inc.id);
  const pos = new Map((guild?.roles ?? []).map((r) => [r.id, r.position]));
  const top = (ids) => Math.max(0, ...(ids ?? []).map((id) => pos.get(id) ?? 0));
  const botTop = top(me?.roles);
  const above = (member?.roles ?? []).filter((id) => (pos.get(id) ?? 0) >= botTop).sort((a, b) => pos.get(b) - pos.get(a));
  inc.info = { ...inc.info, bot: !!member?.user?.bot, above: guild && me ? above.slice(0, 5) : [], owner: guild?.owner_id ?? null };
  await setInfo(env, inc.id, inc.info);
  const embed = incidentEmbed(inc, await listActions(env, inc.id));

  const log = await postLog(env, gid, cfg, embed);
  if (log) await setLogMessage(env, inc.id, log.channel, log.message);
  if (cfg.ownerDm && guild?.owner_id) {
    await dmOwner(env, guild.owner_id, guild.name, embed).catch((e) => console.warn(`antinuke: オーナーへの DM: ${e.message}`));
  }
}

export async function handleNukeMore(ev, env) {
  if (!KEY_RE.test(ev.key ?? "")) return;
  const inc = await getIncident(env, ev.key);
  if (!inc || inc.guild_id !== ev.guild_id || inc.executor !== ev.executor) return;
  if (!(await addActions(env, inc.id, inc.guild_id, ev.actions))) return;
  if (!inc.log_channel || !inc.log_message) return;
  const embed = incidentEmbed(inc, await listActions(env, inc.id));
  await dc(env, `/channels/${inc.log_channel}/messages/${inc.log_message}`, { method: "PATCH", body: JSON.stringify({ embeds: [embed], allowed_mentions: { parse: [] } }) });
}

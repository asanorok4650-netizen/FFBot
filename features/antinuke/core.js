// Anti-Nuke の事件の処理(Gateway から転送された NUKE / NUKE_MORE)
// 数えるのは Gateway(gateway/antinuke.js)。Worker に届くのは、しきい値を超えたとき(NUKE)と、その後の同じ人の操作(NUKE_MORE)だけ
// NUKE: D1 に事件と操作を保存 → 操作した人と bot のロールの位置を調べる → ログに1通 → オーナーに DM(設定)
//   Discord API は、サーバー情報 1 + 操作した人 1 + bot 1 + ログ 1 + DM 2 = 6回
//   隔離する種類なら、操作した人を隔離する(quarantine.js。多くて +3回)。隔離の解除(unq)なら、解かれた人を隔離し直す
// NUKE_MORE: 操作を足して、ログを書き換える(Discord API 1回。隔離の解除が含まれていれば、その対処も)
// ログのボタン: 🔓 隔離を解く(an_b:rel:<事件>)/ ✅ 確認済み(an_b:ok:<事件>)。押せるのはオーナーと信頼するユーザーだけ
import { dc, send, editOriginal } from "../../lib/discord.js";
import { json, reply } from "../../lib/interactions.js";
import { loadSecure } from "../secure/store.js";
import { loadAn } from "./config.js";
import { LABELS, A, UNQ } from "./rules.js";
import { createIncident, getIncident, addActions, listActions, setLogMessage, setInfo, setStatus, deleteIncident } from "./store.js";
import { quarantine, release, fixUnquarantine } from "./quarantine.js";

const KEY_RE = /^\d{15,25}-\d{15,25}-\d{10,16}$/;
const NO_PERM = "このボタンは、サーバーのオーナーと Anti-Nuke の「信頼するユーザー」だけが押せます。";
const QUARANTINED = new Set(["done", "partial"]);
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
  const extra = [];
  if (info.q) extra.push({ name: "隔離", value: info.q.text.slice(0, 1024) });
  if (info.fix?.length) extra.push({ name: "隔離の解除への対処", value: info.fix.join("\n").slice(0, 1024) });
  const status = [info.released ? `🔓 <@${info.released.by}> が隔離を解きました: ${info.released.text}` : "", info.closed ? `✅ <@${info.closed}> が確認済みにしました。` : ""].filter(Boolean);
  if (status.length) extra.push({ name: "対応", value: status.join("\n").slice(0, 1024) });
  const lines = [
    `**操作した人:** <@${inc.executor}>(${inc.executor})${info.bot ? " 🤖 bot" : ""}`,
    inc.kind === UNQ ? "**検知:** 隔離の解除(隔離中の人へのロールの付与・タイムアウトの解除、隔離ロールの変更など)" : `**検知:** ${LABELS[inc.kind] ?? inc.kind} が ${info.count ?? "?"}件${info.window ? ` / ${info.window}秒以内` : ""}`,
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
      { name: "種類ごとの件数", value: Object.entries(counts).map(([k, n]) => `${LABELS[k] ?? k}: ${n}`).join("\n").slice(0, 1024) || "なし" },
      { name: "操作", value: list.slice(0, 1024) || "なし" },
      ...extra,
    ],
    footer: { text: `事件 ${inc.id}` },
    timestamp: new Date(inc.created_at).toISOString(),
  };
}

// ログのボタン
export function incidentButtons(inc) {
  const info = inc.info ?? {};
  const b = [];
  if (QUARANTINED.has(info.q?.state) && !info.released) b.push({ type: 2, style: 1, custom_id: `an_b:rel:${inc.id}`, label: "🔓 隔離を解く" });
  if (!info.closed) b.push({ type: 2, style: 3, custom_id: `an_b:ok:${inc.id}`, label: "✅ 確認済み" });
  return b.length ? [{ type: 1, components: b }] : [];
}

// 送り先: 設定のログチャンネル → セキュリティログ。{ channel, message } か null
async function postLog(env, gid, cfg, embed, components) {
  const targets = [cfg.logChannelId, (await loadSecure(env, gid)).logChannelId].filter(Boolean);
  for (const ch of [...new Set(targets)]) {
    const r = await send(env, ch, { embeds: [embed], components, allowed_mentions: { parse: [] } }).catch(() => null);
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

// 事件の隔離と、隔離の解除への対処。inc.info を書き換える
async function act(env, inc, cfg, { guild, member, me, actions, executorUnq }) {
  const gid = inc.guild_id;
  const fetchMember = async (uid) => (uid === inc.executor ? member : getJson(env, `/guilds/${gid}/members/${uid}`));
  // 先に操作した人を止めてから、解かれた隔離を直す
  if (!QUARANTINED.has(inc.info.q?.state) && (cfg.qkinds.includes(inc.kind) || inc.kind === UNQ || executorUnq)) {
    inc.info.q = await quarantine(env, { gid, uid: inc.executor, guild, member, me, cfg, incidentId: inc.id, reason: `${LABELS[inc.kind] ?? inc.kind}` });
    delete inc.info.q.above;
  }
  const fix = await fixUnquarantine(env, { gid, actions, guild, me, cfg, incidentId: inc.id, fetchMember });
  if (fix.length) inc.info.fix = [...(inc.info.fix ?? []), ...fix].slice(-10);
}

export async function handleNuke(ev, env) {
  const gid = ev.guild_id;
  if (!KEY_RE.test(ev.key ?? "") || !ev.key.startsWith(`${gid}-${ev.executor}-`)) return;
  const cfg = await loadAn(env, gid);
  if (!cfg.enabled) return;

  const inc = { id: ev.key, guild_id: gid, executor: ev.executor, kind: LABELS[ev.kind] ? ev.kind : "chDel", created_at: Date.now(), info: { count: Number(ev.count) || null, window: cfg.window } };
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
  await act(env, inc, cfg, { guild, member, me, actions: ev.actions });
  await setInfo(env, inc.id, inc.info);
  const embed = incidentEmbed(inc, await listActions(env, inc.id));

  const log = await postLog(env, gid, cfg, embed, incidentButtons(inc));
  if (log) await setLogMessage(env, inc.id, log.channel, log.message);
  // 隔離しきれなかったときは、DM の設定に関係なくオーナーに知らせる(オーナーなら誰でも止められる)
  if ((cfg.ownerDm || inc.info.q?.state === "partial") && guild?.owner_id) {
    await dmOwner(env, guild.owner_id, guild.name, embed).catch((e) => console.warn(`antinuke: オーナーへの DM: ${e.message}`));
  }
}

export async function handleNukeMore(ev, env) {
  if (!KEY_RE.test(ev.key ?? "")) return;
  const inc = await getIncident(env, ev.key);
  if (!inc || inc.guild_id !== ev.guild_id || inc.executor !== ev.executor) return;
  if (!(await addActions(env, inc.id, inc.guild_id, ev.actions))) return;
  // 隔離の解除が含まれていたら対処する(ログだけの事件でも、この人を隔離する)
  if ((ev.actions ?? []).some((a) => a.kinds?.includes(UNQ))) {
    const cfg = await loadAn(env, inc.guild_id);
    if (cfg.enabled) {
      const [guild, member, me] = await Promise.all([
        getJson(env, `/guilds/${inc.guild_id}`),
        getJson(env, `/guilds/${inc.guild_id}/members/${inc.executor}`),
        getJson(env, `/guilds/${inc.guild_id}/members/${env.DISCORD_APP_ID}`),
      ]);
      await act(env, inc, cfg, { guild, member, me, actions: ev.actions, executorUnq: true });
      await setInfo(env, inc.id, inc.info);
    }
  }
  await refreshLog(env, inc);
}

async function refreshLog(env, inc) {
  if (!inc.log_channel || !inc.log_message) return null;
  const embed = incidentEmbed(inc, await listActions(env, inc.id));
  return dc(env, `/channels/${inc.log_channel}/messages/${inc.log_message}`, {
    method: "PATCH",
    body: JSON.stringify({ embeds: [embed], components: incidentButtons(inc), allowed_mentions: { parse: [] } }),
  });
}

// ---------- ログのボタン ----------
export async function handleButton(i, env, ctx) {
  const gid = i.guild_id;
  const uid = i.member?.user?.id;
  const [, op, key] = (i.data.custom_id ?? "").split(":");
  const inc = KEY_RE.test(key ?? "") ? await getIncident(env, key) : null;
  if (!inc || inc.guild_id !== gid) return reply("この事件の記録は見つかりませんでした(30日を過ぎると消えます)。");
  const [cfg, guild] = await Promise.all([loadAn(env, gid), getJson(env, `/guilds/${gid}`)]);
  if (!guild) return reply("⚠️ サーバー情報を取得できませんでした。もう一度押してください。");
  if (uid !== guild.owner_id && !cfg.trusted.includes(uid)) return reply(NO_PERM);
  const view = async () => ({ embeds: [incidentEmbed(inc, await listActions(env, inc.id))], components: incidentButtons(inc), allowed_mentions: { parse: [] } });

  if (op === "ok") {
    inc.info.closed = uid;
    await setInfo(env, inc.id, inc.info);
    await setStatus(env, inc.id, "closed");
    return json({ type: 7, data: await view() });
  }
  if (op === "rel") {
    if (inc.info.released) return json({ type: 7, data: await view() });
    // 複数回の Discord API を使うので、先に応答して後から書き換える
    ctx.waitUntil(
      (async () => {
        const [member, me] = await Promise.all([getJson(env, `/guilds/${gid}/members/${inc.executor}`), getJson(env, `/guilds/${gid}/members/${env.DISCORD_APP_ID}`)]);
        const text = await release(env, { gid, uid: inc.executor, guild, member, me, cfg, who: i.member?.user?.username ?? uid });
        if (!text.startsWith("⚠️")) {
          inc.info.released = { by: uid, text };
          await setInfo(env, inc.id, inc.info);
          await setStatus(env, inc.id, "released");
        }
        const body = await view();
        if (text.startsWith("⚠️")) body.embeds.push({ description: text, color: 0xed4245 });
        await editOriginal(i, body);
      })().catch((e) => console.error(e))
    );
    return json({ type: 6 });
  }
  return reply("未対応の操作です。");
}

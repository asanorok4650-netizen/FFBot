// Anti-Nuke の事件の処理(Gateway から転送された NUKE / NUKE_MORE)
// 数えるのは Gateway(gateway/antinuke.js)。Worker に届くのは、しきい値を超えたとき(NUKE)と、その後の同じ人の操作(NUKE_MORE)だけ
// NUKE: D1 に事件と操作を保存 → 操作した人と bot のロールの位置を調べる → ログに1通 → オーナーに DM(設定)
//   Discord API は、サーバー情報 1 + 操作した人 1 + bot 1 + ログ 1 + DM 2 = 6回
//   隔離する種類なら、操作した人を隔離する(quarantine.js。多くて +3回)。隔離の解除(unq)なら、解かれた人を隔離し直す
// NUKE_MORE: 操作を足して、ログを書き換える(Discord API 1回。隔離の解除が含まれていれば、その対処も)
// ログのボタン: ♻️ 巻き戻す(an_b:rs:<事件> → 確認 an_b:rsc:<事件>:<期限>:<署名>)/ 🔓 隔離を解く(an_b:rel:<事件>)/ ✅ 確認済み(an_b:ok:<事件>)
//   押せるのはオーナーと信頼するユーザーだけ。巻き戻しは restore.js(数件ずつ。続きは毎分の cron が restoreStep で進める)
import { dc, send, editOriginal } from "../../lib/discord.js";
import { pokeGateway } from "../../lib/gateway.js";
import { json, reply } from "../../lib/interactions.js";
import { loadSecure } from "../secure/store.js";
import { loadAn } from "./config.js";
import { LABELS, A, UNQ, countOf, unitOf } from "./rules.js";
import { sign, expOf, expired } from "../../lib/challenge.js";
import {
  createIncident,
  getIncident,
  addActions,
  listActions,
  setLogMessage,
  setInfo,
  setInfoStatus,
  deleteIncident,
  startRestore,
  acquireRestore,
  releaseRestore,
  setActionState,
  saveRestoreMap,
  quarantinedSet,
} from "./store.js";
import { quarantine, release, fixUnquarantine } from "./quarantine.js";
import { runRestore } from "./restore.js";

const KEY_RE = /^\d{15,25}-\d{15,25}-\d{10,16}$/;
const NO_PERM = "このボタンは、サーバーのオーナーと Anti-Nuke の「信頼するユーザー」だけが押せます。";
const QUARANTINED = new Set(["done", "partial"]);
const CONFIRM_MS = 5 * 60_000;
const RESTORE_ICON = { done: "✅", fail: "❌", skip: "➖", wip: "⏳" };
const UNRESTORABLE_NOTE = "戻せないもの: 消されたメッセージ、キックされた人(BAN は解きますが、どちらも招待し直しが必要です)、消されたロールを持っていた人、消された Webhook、アイコンなどの画像";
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
      return `⚙️ サーバー設定を変更: ${(a.changes ?? []).map((c) => String(c.key).replace(/[^\w]/g, "")).join("・") || "?"}`;
    default:
      return `・操作(種類 ${a.type})`;
  }
}

// 事件のログの埋め込み(事件の情報 + 保存した操作の一覧から作る。NUKE_MORE のたびに作り直す)
export function incidentEmbed(inc, actions) {
  const info = inc.info ?? {};
  // 種類ごとの数(チャンネルの権限の変更は、変えられたチャンネルの数)
  const counts = {};
  for (const k of new Set(actions.flatMap((a) => a.kinds ?? []))) counts[k] = countOf(actions, k);
  const extra = [];
  if (info.q) extra.push({ name: "隔離", value: info.q.text.slice(0, 1024) });
  if (info.fix?.length) extra.push({ name: "隔離の解除への対処", value: info.fix.join("\n").slice(0, 1024) });
  const status = [info.released ? `🔓 <@${info.released.by}> が隔離を解きました: ${info.released.text}` : "", info.closed ? `✅ <@${info.closed}> が確認済みにしました。` : ""].filter(Boolean);
  if (status.length) extra.push({ name: "対応", value: status.join("\n").slice(0, 1024) });
  if (inc.restore_status) extra.push({ name: "♻️ 巻き戻し", value: restoreText(inc, actions).slice(0, 1024) });
  const lines = [
    `**操作した人:** <@${inc.executor}>(${inc.executor})${info.bot ? " 🤖 bot" : ""}`,
    inc.kind === UNQ ? "**検知:** 隔離の解除(隔離中の人へのロールの付与・タイムアウトの解除、隔離ロールの変更など)" : `**検知:** ${LABELS[inc.kind] ?? inc.kind} が ${info.count ?? "?"}${unitOf(inc.kind)}${info.window ? ` / ${info.window}秒以内` : ""}`,
    `**記録した操作:** ${actions.length}件`,
  ];
  if (info.above?.length) lines.push(`⚠️ この人は bot より上のロール ${info.above.map((id) => `<@&${id}>`).join(" ")} を持っています。オーナーがロールを外すか、bot のロールを上に移動してください。`);
  if (info.owner) lines.push(`オーナー: <@${info.owner}>`);
  const icon = (a) => (inc.restore_status ? `${RESTORE_ICON[(a.restore ?? "").split(":")[0]] ?? "⏳"} ` : "");
  const shown = actions.slice(0, MAX_TARGETS).map((a) => icon(a) + describe(a));
  let list = shown.join("\n");
  if (actions.length > MAX_TARGETS) list += `\n…ほか ${actions.length - MAX_TARGETS}件`;
  return {
    title: "🛡️ Anti-Nuke: 不審な管理操作を検知しました",
    description: lines.join("\n").slice(0, 2000),
    color: 0xed4245,
    fields: [
      { name: "種類ごとの件数", value: Object.entries(counts).map(([k, n]) => `${LABELS[k] ?? k}: ${n}${unitOf(k)}`).join("\n").slice(0, 1024) || "なし" },
      { name: "操作", value: list.slice(0, 1024) || "なし" },
      ...extra,
    ],
    footer: { text: `事件 ${inc.id}` },
    timestamp: new Date(inc.created_at).toISOString(),
  };
}

// 巻き戻しの進み具合
function restoreText(inc, actions) {
  const n = { done: 0, fail: 0, skip: 0, wait: 0 };
  for (const a of actions) {
    const k = (a.restore ?? "").split(":")[0];
    n[k in n ? k : "wait"]++;
  }
  const head =
    inc.restore_status === "done"
      ? `<@${inc.restore_by}> が巻き戻しました。戻した ${n.done} / 失敗 ${n.fail} / 戻さない ${n.skip}`
      : `<@${inc.restore_by}> が巻き戻しを始めました。戻した ${n.done} / 失敗 ${n.fail} / 戻さない ${n.skip} / 残り ${n.wait}(残りは1分ごとに進めます)`;
  const notes = actions
    .filter((a) => /^(fail|skip):/.test(a.restore ?? ""))
    .map((a) => `${RESTORE_ICON[a.restore.split(":")[0]]} ${a.restore.slice(5)}`);
  const uniq = [...new Set(notes)];
  const lines = [head, ...uniq.slice(0, 8), uniq.length > 8 ? `…ほか ${uniq.length - 8}件` : ""];
  if (inc.restore_status === "done") lines.push(UNRESTORABLE_NOTE);
  return lines.filter(Boolean).join("\n");
}

// ログのボタン
export function incidentButtons(inc) {
  const info = inc.info ?? {};
  const b = [];
  if (!inc.restore_status) b.push({ type: 2, style: 4, custom_id: `an_b:rs:${inc.id}`, label: "♻️ 巻き戻す" });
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
// 隔離中の人が変わったら true(呼び出し側が、ログや DM を出したあとで1回だけ pokeGateway する)
async function act(env, inc, cfg, { guild, member, me, actions, executorUnq }) {
  const gid = inc.guild_id;
  const fetchMember = async (uid) => (uid === inc.executor ? member : getJson(env, `/guilds/${gid}/members/${uid}`));
  let changed = false;
  // 先に操作した人を止めてから、解かれた隔離を直す
  if (!QUARANTINED.has(inc.info.q?.state) && (cfg.qkinds.includes(inc.kind) || inc.kind === UNQ || executorUnq)) {
    inc.info.q = await quarantine(env, { gid, uid: inc.executor, guild, member, me, cfg, incidentId: inc.id, reason: `${LABELS[inc.kind] ?? inc.kind}` });
    delete inc.info.q.above;
    changed = QUARANTINED.has(inc.info.q.state);
  }
  const fix = await fixUnquarantine(env, { gid, actions, guild, me, cfg, incidentId: inc.id, fetchMember });
  if (fix.length) inc.info.fix = [...(inc.info.fix ?? []), ...fix].slice(-10);
  return changed || fix.length > 0;
}

export async function handleNuke(ev, env) {
  const gid = ev.guild_id;
  if (!KEY_RE.test(ev.key ?? "") || !ev.key.startsWith(`${gid}-${ev.executor}-`)) return;
  const cfg = await loadAn(env, gid);
  // 信頼するユーザーは Gateway が数えないが、設定を変えた直後のずれに備えてここでも除く(保存や Discord API の前に)
  if (!cfg.enabled || cfg.trusted.includes(ev.executor)) return;

  const inc = { id: ev.key, guild_id: gid, executor: ev.executor, kind: LABELS[ev.kind] ? ev.kind : "chDel", created_at: Date.now(), info: { count: Number(ev.count) || null, window: cfg.window } };
  // 先に保存する(3秒後に届く NUKE_MORE が、Discord API を待っている間に来ても足せるように)
  // 同じ事件が2回届いたら(Gateway の送り直し)、2回目は何もしない
  if (!(await createIncident(env, { id: inc.id, guildId: gid, executor: inc.executor, kind: inc.kind, info: inc.info, createdAt: inc.created_at }))) return;
  await addActions(env, inc.id, gid, ev.actions, 0);

  const [guild, member, me] = await Promise.all([
    getJson(env, `/guilds/${gid}`),
    getJson(env, `/guilds/${gid}/members/${ev.executor}`),
    getJson(env, `/guilds/${gid}/members/${env.DISCORD_APP_ID}`),
  ]);
  // オーナーも同じ(オーナーかどうかはサーバー情報を取るまで分からない)
  if (guild?.owner_id === ev.executor) return deleteIncident(env, inc.id);
  const pos = new Map((guild?.roles ?? []).map((r) => [r.id, r.position]));
  const top = (ids) => Math.max(0, ...(ids ?? []).map((id) => pos.get(id) ?? 0));
  const botTop = top(me?.roles);
  const above = (member?.roles ?? []).filter((id) => (pos.get(id) ?? 0) >= botTop).sort((a, b) => pos.get(b) - pos.get(a));
  inc.info = { ...inc.info, bot: !!member?.user?.bot, above: guild && me ? above.slice(0, 5) : [], owner: guild?.owner_id ?? null };
  const changed = await act(env, inc, cfg, { guild, member, me, actions: ev.actions });
  await setInfo(env, inc.id, inc.info);
  const embed = incidentEmbed(inc, await listActions(env, inc.id));

  const log = await postLog(env, gid, cfg, embed, incidentButtons(inc));
  if (log) await setLogMessage(env, inc.id, log.channel, log.message);
  // 隔離しきれなかったときは、DM の設定に関係なくオーナーに知らせる(オーナーなら誰でも止められる)
  if ((cfg.ownerDm || inc.info.q?.state === "partial") && guild?.owner_id) {
    await dmOwner(env, guild.owner_id, guild.name, embed).catch((e) => console.warn(`antinuke: オーナーへの DM: ${e.message}`));
  }
  // ログと DM を先に出す(Gateway への取り直しの依頼は、Render を往復するので時間がかかる)
  if (changed) await pokeGateway(env);
}

export async function handleNukeMore(ev, env) {
  if (!KEY_RE.test(ev.key ?? "")) return;
  const inc = await getIncident(env, ev.key);
  if (!inc || inc.guild_id !== ev.guild_id || inc.executor !== ev.executor) return;
  const added = await addActions(env, inc.id, inc.guild_id, ev.actions);
  const unq = (ev.actions ?? []).some((a) => a.kinds?.includes(UNQ));
  // 上限で保存しなかった分も、隔離の解除なら対処する
  if (!added && !unq) return;
  // 隔離の解除が含まれていたら対処する(ログだけの事件でも、この人を隔離する)
  let changed = false;
  if (unq) {
    const cfg = await loadAn(env, inc.guild_id);
    if (cfg.enabled) {
      const [guild, member, me] = await Promise.all([
        getJson(env, `/guilds/${inc.guild_id}`),
        getJson(env, `/guilds/${inc.guild_id}/members/${inc.executor}`),
        getJson(env, `/guilds/${inc.guild_id}/members/${env.DISCORD_APP_ID}`),
      ]);
      changed = await act(env, inc, cfg, { guild, member, me, actions: ev.actions, executorUnq: true });
      await setInfo(env, inc.id, inc.info);
    }
  }
  await refreshLog(env, inc);
  if (changed) await pokeGateway(env);
}

// actions: 読み込み済みの操作の一覧(なければ D1 から読む)
export async function refreshLog(env, inc, actions = null) {
  if (!inc.log_channel || !inc.log_message) return null;
  const embed = incidentEmbed(inc, actions ?? (await listActions(env, inc.id)));
  return dc(env, `/channels/${inc.log_channel}/messages/${inc.log_message}`, {
    method: "PATCH",
    body: JSON.stringify({ embeds: [embed], components: incidentButtons(inc), allowed_mentions: { parse: [] } }),
  });
}

// ---------- 巻き戻し ----------
// 1回分を進めて、ログを書き換える(ボタンを押したときと、毎分の cron から)。budget.left を減らす
export async function restoreStep(env, id, budget) {
  const inc = await acquireRestore(env, id);
  if (!inc) return false;
  let done = false;
  let actions = null;
  try {
    // 1週間たっても終わらない(権限がなく毎回失敗する)ものは、残りを失敗として終える
    if (Date.now() - inc.created_at > 7 * 86_400_000) {
      actions = await listActions(env, id);
      for (const a of actions) {
        if (a.restore && !a.restore.startsWith("wip:")) continue;
        a.restore = "fail:期限切れ(1週間)で中止しました";
        await setActionState(env, a.id, a.restore);
      }
      done = true;
    } else {
      const r = await runRestore(env, inc, budget, { listActions, setActionState, saveMap: saveRestoreMap, quarantined: quarantinedSet });
      done = r.done;
      actions = r.actions ?? null;
    }
  } finally {
    await releaseRestore(env, id, done);
  }
  // 事件はボタン(確認済み・隔離の解除)で変わることがあるので読み直す。操作の一覧は runRestore が最後に読んだものを使う
  const now = await getIncident(env, id);
  budget.left--;
  await refreshLog(env, now, actions);
  return done;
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

  // ♻️ 巻き戻す → 本人だけに見える確認(署名付きのボタン。5分)
  if (op === "rs") {
    if (inc.restore_status) return reply("この事件はすでに巻き戻しを始めています。");
    const exp = expOf(CONFIRM_MS);
    const sig = await sign(env, "antinuke", `${gid}:${uid}:${inc.id}:${exp}`);
    return json({
      type: 4,
      data: {
        flags: 64,
        content: [
          "**この事件の操作を巻き戻しますか?**",
          "消されたロール → カテゴリ → チャンネルを写しから作り直し、変えられた設定・権限を戻し、BAN を解き、作られたチャンネル・ロール・Webhook を消します。",
          "API の回数の制限があるため、数件ずつ進めます(多いと数分かかります)。進み具合はログに出ます。",
          inc.info?.above?.length || inc.info?.q?.state === "partial" ? "⚠️ 操作した人を隔離しきれていません。操作が続いている場合は、先にオーナーがその人のロールを外してください。" : "",
          `※ ${UNRESTORABLE_NOTE}`,
        ]
          .filter(Boolean)
          .join("\n"),
        components: [{ type: 1, components: [{ type: 2, style: 4, custom_id: `an_b:rsc:${inc.id}:${exp}:${sig}`, label: "♻️ 巻き戻しを始める" }] }],
        allowed_mentions: { parse: [] },
      },
    });
  }
  if (op === "rsc") {
    const [, , , exp, sig] = (i.data.custom_id ?? "").split(":");
    if (expired(exp) || (await sign(env, "antinuke", `${gid}:${uid}:${inc.id}:${exp}`)) !== sig) {
      return json({ type: 7, data: { content: "⚠️ 確認の期限が切れました。ログの「♻️ 巻き戻す」をもう一度押してください。", components: [] } });
    }
    if (!(await startRestore(env, inc.id, uid))) return json({ type: 7, data: { content: "この事件はすでに巻き戻しを始めています。", components: [] } });
    // この呼び出しで使える分だけ進める(続きは毎分の cron)
    ctx.waitUntil(restoreStep(env, inc.id, { left: Math.max(5, (Number(env.SUBREQUEST_BUDGET) || 35) - 3) }).catch((e) => console.error(e)));
    return json({ type: 7, data: { content: "♻️ 巻き戻しを始めました。進み具合はログのメッセージに出ます。", components: [] } });
  }

  if (op === "ok") {
    inc.info.closed = uid;
    await setInfoStatus(env, inc.id, inc.info, "closed");
    return json({ type: 7, data: await view() });
  }
  if (op === "rel") {
    if (inc.info.released) return json({ type: 7, data: await view() });
    // 複数回の Discord API を使うので、先に応答して後から書き換える
    ctx.waitUntil(
      (async () => {
        const [member, me] = await Promise.all([getJson(env, `/guilds/${gid}/members/${inc.executor}`), getJson(env, `/guilds/${gid}/members/${env.DISCORD_APP_ID}`)]);
        const text = await release(env, { gid, uid: inc.executor, guild, member, me, cfg, who: i.member?.user?.username ?? uid });
        const ok = !text.startsWith("⚠️");
        if (ok) {
          inc.info.released = { by: uid, text };
          await setInfoStatus(env, inc.id, inc.info, "released");
        }
        const body = await view();
        if (!ok) body.embeds.push({ description: text, color: 0xed4245 });
        await editOriginal(i, body);
        if (ok) await pokeGateway(env); // 隔離中の人の一覧が変わった
      })().catch((e) => console.error(e))
    );
    return json({ type: 6 });
  }
  return reply("未対応の操作です。");
}

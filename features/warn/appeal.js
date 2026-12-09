// 警告への異議申し立て(警告の設定で「異議申し立て」をオンにしたとき)
//   1. 警告文(DM・チャンネル)の「🙋 異議を申し立てる」→ 入力欄(warn_ap:<サーバー>:<警告> → warn_apm:<サーバー>:<警告>)。DMから押せるよう、サーバーIDを custom_id に入れる
//   2. 申し立て用のチケットチャンネルを作る(本人・bot・チケットの対応ロール・警告できるロールだけが見られる。チケットのカテゴリに作る)
//      タイムアウト中なら、申し立て中ロールを付けてからタイムアウトを解除する。申し立て中ロールは全チャンネルで発言を拒否されている(APPEAL_DENY)が、
//      チケットチャンネルでは本人の権限の上書き(メンバー単位は役職より優先)で発言できる
//   3. 担当者が「✅ 認める」(警告を取り消し)か「❌ 却下」(残りの時間だけタイムアウトし直す)。どちらでも申し立て中ロールは外す(warn_ad:<ok|ng>:<警告>)
//   4. 判断がないまま元のタイムアウトの終了時刻を過ぎたら、cron が申し立て中ロールを外す(scheduled)
// チャンネルを閉じる(ログを保存して削除)のは、チケットの「チケットを閉じる」ボタンをそのまま使う(ticket_close。名前・トピックもチケットの形にそろえる)
// D1: warn_appeals(schema.sql / migrations/008-warn-appeal.sql)
import { dc, send, editOriginal } from "../../lib/discord.js";
import { json, reply } from "../../lib/interactions.js";
import { str, modalValues } from "../../lib/ui.js";
import { loadTc, PERM } from "../ticket/config.js";
import { loadWc, APPEAL_DENY } from "./config.js";
import { getWarning, revokeWarnings } from "./store.js";
import { canWarn, logChannelOf } from "./core.js";

export const appealPrefix = ["warn_ap:", "warn_apm:", "warn_ad:"];
const COLOR = 0x5865f2;
const ts = (ms, f = "f") => `<t:${Math.floor(ms / 1000)}:${f}>`;
const chLink = (gid, ch) => `https://discord.com/channels/${gid}/${ch}`;
const audit = (text) => ({ "X-Audit-Log-Reason": encodeURIComponent(text.slice(0, 400)) });
const D1_NOTE = "⚠️ 異議申し立てを処理できませんでした。D1のマイグレーション 008-warn-appeal.sql が未適用の可能性があります。";

// ---------- D1 ----------
const getAppeal = (env, wid) => env.DB.prepare("SELECT * FROM warn_appeals WHERE warning_id = ?").bind(wid).first();
const openAppealOf = (env, gid, uid) => env.DB.prepare("SELECT * FROM warn_appeals WHERE guild_id = ? AND user_id = ? AND state = 'open' LIMIT 1").bind(gid, uid).first();
// 申し立ての枠を取る(同じ警告は1回だけ)。取れたら true
async function claim(env, gid, uid, wid) {
  const r = await env.DB.prepare("INSERT INTO warn_appeals (warning_id, guild_id, user_id, state, created_at) VALUES (?, ?, ?, 'open', ?) ON CONFLICT (warning_id) DO NOTHING")
    .bind(wid, gid, uid, Date.now())
    .run();
  return r.meta.changes === 1;
}
const unclaim = (env, wid) => env.DB.prepare("DELETE FROM warn_appeals WHERE warning_id = ? AND channel_id IS NULL").bind(wid).run();
const clearRole = (env, wid) => env.DB.prepare("UPDATE warn_appeals SET role_id = NULL WHERE warning_id = ?").bind(wid).run();

// ロールを外す(いない・外し済みの 404 も外れたとみなす)
async function removeRole(env, gid, uid, rid, why) {
  const r = await dc(env, `/guilds/${gid}/members/${uid}/roles/${rid}`, { method: "DELETE", headers: audit(why) });
  return r.ok || r.status === 404;
}

// ---------- 1. ボタン → 入力欄 ----------
async function onButton(i, env, gid, wid) {
  const uid = i.user?.id ?? i.member?.user?.id;
  const cfg = await loadWc(env, gid);
  if (!cfg.appeal || !cfg.appealRoleId) return reply("このサーバーでは、いまは異議申し立てを受け付けていません。");
  const w = await getWarning(env, gid, wid);
  if (!w || w.user_id !== uid) return reply("この警告に申し立てできるのは、警告された本人だけです。");
  if (w.revoked_at) return reply("この警告はすでに取り消されています。");
  const prev = await getAppeal(env, wid);
  if (prev) {
    if (prev.state === "open") return reply(`この警告への申し立ては受付済みです${prev.channel_id ? `: ${chLink(gid, prev.channel_id)}` : ""}`);
    return reply(`この警告への申し立ては、すでに${prev.state === "accepted" ? "認められています" : "却下されています"}。`);
  }
  const other = await openAppealOf(env, gid, uid);
  if (other) return reply(`ほかの警告への申し立てが審査中です${other.channel_id ? `: ${chLink(gid, other.channel_id)}` : ""}。終わってからもう一度お試しください。`);
  return json({
    type: 9,
    data: {
      custom_id: `warn_apm:${gid}:${wid}`,
      title: `異議申し立て(警告 #${wid})`,
      components: [
        {
          type: 18,
          label: "申し立ての内容",
          description: "警告に納得できない理由を書いてください。担当者とのチャンネルが作られます",
          component: { type: 4, custom_id: "body", style: 2, required: true, min_length: 10, max_length: 1500 },
        },
      ],
    },
  });
}

// ---------- 2. 申し立てを受け付ける ----------
async function openAppeal(env, gid, wid, user, body) {
  const uid = user.id;
  const cfg = await loadWc(env, gid);
  if (!cfg.appeal || !cfg.appealRoleId) return "このサーバーでは、いまは異議申し立てを受け付けていません。";
  const w = await getWarning(env, gid, wid);
  if (!w || w.user_id !== uid || w.revoked_at) return "この警告には申し立てできません(取り消し済みの可能性があります)。";

  const mr = await dc(env, `/guilds/${gid}/members/${uid}`);
  if (!mr.ok) return mr.status === 404 ? "サーバーにいないため、申し立てできません。" : `サーバーの情報を確認できませんでした(${mr.status})。`;
  const member = await mr.json();

  const other = await openAppealOf(env, gid, uid);
  if (other) return `ほかの警告への申し立てが審査中です${other.channel_id ? `: ${chLink(gid, other.channel_id)}` : ""}。`;
  if (!(await claim(env, gid, uid, wid))) return "この警告への申し立ては受付済みです。";

  // チャンネルを作る(チケットのカテゴリ・対応ロールを使う)。作れなかったら枠を返す
  const tc = await loadTc(env, gid);
  const viewers = [...new Set([tc.staffRoleId, ...cfg.warnRoles].filter(Boolean))];
  const base = (user.username ?? "").toLowerCase().replace(/[^a-z0-9_-]/g, "") || uid.slice(-4);
  const make = (parent) =>
    dc(env, `/guilds/${gid}/channels`, {
      method: "POST",
      headers: audit(`/warn: 異議申し立て(警告 #${wid})`),
      body: JSON.stringify({
        name: `ticket-appeal-${base}-${Date.now().toString(36).slice(-4)}`.slice(0, 90),
        type: 0,
        topic: `チケット: 異議申し立て(警告 #${wid})`,
        ...(parent ? { parent_id: parent } : {}),
        permission_overwrites: [
          { id: gid, type: 0, deny: "1024" },
          { id: uid, type: 1, allow: PERM },
          { id: env.DISCORD_APP_ID, type: 1, allow: PERM },
          ...viewers.map((id) => ({ id, type: 0, allow: PERM })),
        ],
      }),
    });
  let cr = await make(tc.categoryId);
  if (!cr.ok && cr.status === 400 && tc.categoryId) cr = await make(null); // カテゴリが消えた・満杯
  if (!cr.ok) {
    await unclaim(env, wid);
    return `申し立て用のチャンネルを作れませんでした(${cr.status})。サーバーの管理者に連絡してください。`;
  }
  const ch = await cr.json();

  // タイムアウト中なら、申し立て中ロールに切り替える(ロールを付けられなかったら、タイムアウトは解除しない)
  const until = Date.parse(member.communication_disabled_until ?? "") || 0;
  let lifted = false;
  let roleId = null;
  const notes = [];
  if (until > Date.now()) {
    const pr = await dc(env, `/guilds/${gid}/members/${uid}/roles/${cfg.appealRoleId}`, { method: "PUT", headers: audit(`/warn: 異議申し立て中(警告 #${wid})`) });
    if (pr.ok) {
      roleId = cfg.appealRoleId;
      const tr = await dc(env, `/guilds/${gid}/members/${uid}`, { method: "PATCH", headers: audit(`/warn: 異議申し立てのためタイムアウトを一時解除(警告 #${wid})`), body: JSON.stringify({ communication_disabled_until: null }) });
      lifted = tr.ok;
      if (!tr.ok) notes.push(`⚠️ タイムアウトを解除できませんでした(${tr.status})`);
    } else notes.push(`⚠️ 申し立て中ロールを付けられなかったため、タイムアウトは解除していません(${pr.status})`);
  }
  await env.DB.prepare("UPDATE warn_appeals SET channel_id = ?, timeout_until = ?, role_id = ? WHERE warning_id = ?")
    .bind(ch.id, lifted || roleId ? until : null, roleId, wid)
    .run();

  const timeoutText = lifted
    ? `解除して申し立て中ロール <@&${roleId}> に切り替えました(元の終了 ${ts(until)}。却下なら残りの時間だけタイムアウトし直します)`
    : until > Date.now()
      ? `タイムアウト中(${ts(until)} まで)。${notes.join(" ")}`
      : "なし";
  await send(env, ch.id, {
    content: [`<@${uid}> 異議申し立てを受け付けました。担当者の返事をお待ちください。`, viewers.map((r) => `<@&${r}>`).join(" ")].filter(Boolean).join("\n"),
    allowed_mentions: { users: [uid], roles: viewers },
    embeds: [
      {
        title: `🙋 異議申し立て(警告 #${wid})`,
        color: COLOR,
        fields: [
          { name: "申し立てた人", value: `<@${uid}>`, inline: true },
          { name: "警告", value: `${ts(w.created_at, "d")} +${w.points}点(<@${w.moderator_id}>)`, inline: true },
          { name: "警告の理由", value: w.reason.slice(0, 1000) },
          ...(w.link ? [{ name: "対象のメッセージ", value: w.link }] : []),
          { name: "申し立ての内容", value: body.slice(0, 1024) },
          { name: "タイムアウト", value: timeoutText.slice(0, 1024) },
        ],
        timestamp: new Date().toISOString(),
      },
    ],
    components: [
      {
        type: 1,
        components: [
          { type: 2, style: 3, custom_id: `warn_ad:ok:${wid}`, label: "認める(警告を取り消す)", emoji: { name: "✅" } },
          { type: 2, style: 2, custom_id: `warn_ad:ng:${wid}`, label: "却下", emoji: { name: "❌" } },
          { type: 2, style: 4, custom_id: `ticket_close:${uid}`, label: "チケットを閉じる" },
        ],
      },
    ],
  });

  const logId = await logChannelOf(env, gid, cfg);
  if (logId) {
    await send(env, logId, {
      embeds: [{ title: `🙋 異議申し立て(警告 #${wid})`, description: `<@${uid}> が申し立てました: <#${ch.id}>\nタイムアウト: ${timeoutText}`.slice(0, 4000), color: COLOR, timestamp: new Date().toISOString() }],
      allowed_mentions: { parse: [] },
    }).catch(() => {});
  }

  return [
    `✅ 異議申し立てを受け付けました。担当者とのチャンネルはこちらです: ${chLink(gid, ch.id)}`,
    lifted ? "タイムアウトを一時的に解除しました。申し立ての間は、このチャンネル以外では発言できません。" : "",
    ...notes,
  ]
    .filter(Boolean)
    .join("\n");
}

// ---------- 3. 担当者の判断 ----------
async function decide(i, env, ok, wid) {
  const gid = i.guild_id;
  const by = i.member.user;
  const now = Date.now();
  const a = (
    await env.DB.prepare("UPDATE warn_appeals SET state = ?, decided_at = ?, decided_by = ? WHERE warning_id = ? AND guild_id = ? AND state = 'open' RETURNING *")
      .bind(ok ? "accepted" : "rejected", now, by.id, wid, gid)
      .all()
  ).results[0];
  if (!a) return { text: "この申し立ては、すでに判断済みです。" };

  const lines = [];
  if (ok) {
    const n = await revokeWarnings(env, gid, [wid], by.id, now);
    lines.push(n ? `警告 #${wid} を取り消しました。` : `警告 #${wid} はすでに取り消されていました。`);
  }
  if (a.role_id) {
    if (await removeRole(env, gid, a.user_id, a.role_id, `/warn: 異議申し立ての${ok ? "承認" : "却下"} (${by.username})`)) await clearRole(env, wid);
    else lines.push(`⚠️ 申し立て中ロール <@&${a.role_id}> を外せませんでした。手動で外してください。`);
  }
  if (!ok) {
    if (a.timeout_until > now) {
      const tr = await dc(env, `/guilds/${gid}/members/${a.user_id}`, {
        method: "PATCH",
        headers: audit(`/warn: 異議申し立ての却下で、残りのタイムアウトを戻す (${by.username})`),
        body: JSON.stringify({ communication_disabled_until: new Date(a.timeout_until).toISOString() }),
      });
      lines.push(tr.ok ? `タイムアウトを戻しました(${ts(a.timeout_until)} まで)。` : `⚠️ タイムアウトを戻せませんでした(${tr.status})。`);
    } else if (a.timeout_until) lines.push("元のタイムアウトの時間は過ぎているので、タイムアウトは戻していません。");
  } else if (a.timeout_until > now) lines.push("タイムアウトは解除したままです。");

  const result = `${ok ? "✅ 認められました" : "❌ 却下されました"}(<@${by.id}>、${ts(now)})\n${lines.join("\n")}`;
  if (a.channel_id) await send(env, a.channel_id, { content: `<@${a.user_id}> 申し立ての結果: ${result}`, allowed_mentions: { users: [a.user_id] } }).catch(() => {});
  const cfg = await loadWc(env, gid);
  const logId = await logChannelOf(env, gid, cfg);
  if (logId) {
    await send(env, logId, {
      embeds: [{ title: `🙋 異議申し立ての結果(警告 #${wid})`, description: `<@${a.user_id}>: ${result}`.slice(0, 4000), color: ok ? 0x57f287 : 0x99aab5, timestamp: new Date(now).toISOString() }],
      allowed_mentions: { parse: [] },
    }).catch(() => {});
  }
  return { result };
}

export async function handleAppeal(i, env, ctx) {
  const id = i.data.custom_id;
  try {
    if (id.startsWith("warn_ap:")) {
      const [, gid, wid] = id.split(":");
      return await onButton(i, env, gid, Number(wid));
    }
    if (id.startsWith("warn_apm:") && i.type === 5) {
      const [, gid, wid] = id.split(":");
      const user = i.user ?? i.member?.user;
      const body = str(modalValues(i).body);
      ctx.waitUntil(
        openAppeal(env, gid, Number(wid), user, body)
          .catch((e) => (console.error(e), `${D1_NOTE}(${e.message})`))
          .then((text) => editOriginal(i, text))
      );
      return json({ type: 5, data: { flags: 64 } });
    }
    if (id.startsWith("warn_ad:")) {
      if (!i.guild_id) return reply("サーバーの中で使ってください。");
      const [, kind, wid] = id.split(":");
      const [cfg, tc] = await Promise.all([loadWc(env, i.guild_id), loadTc(env, i.guild_id)]);
      const staff = tc.staffRoleId && i.member.roles?.includes(tc.staffRoleId);
      if (!(canWarn(i, cfg) || staff)) return reply("判断できるのは、チケットの対応ロール・警告できる人・管理者だけです。");
      const a = await getAppeal(env, Number(wid));
      if (!a || a.state !== "open") return reply("この申し立ては、すでに判断済みです。");
      if (a.user_id === i.member.user.id) return reply("自分の申し立ては判断できません。");
      // 判断の結果でボタンを外す(チケットを閉じるボタンだけ残す)。時間がかかるので、先に「変更なし」で返してから書き換える
      ctx.waitUntil(
        decide(i, env, kind === "ok", Number(wid))
          .catch((e) => (console.error(e), { text: `${D1_NOTE}(${e.message})` }))
          .then(async (res) => {
            if (!res.result) return; // 判断済みなどは、元のメッセージを変えない
            const old = i.message?.embeds?.[0] ?? {};
            const close = (i.message?.components?.[0]?.components ?? []).filter((c) => c.custom_id?.startsWith("ticket_close:"));
            await editOriginal(i, {
              embeds: [{ ...old, color: kind === "ok" ? 0x57f287 : 0x99aab5, fields: [...(old.fields ?? []), { name: "結果", value: res.result.slice(0, 1024) }] }],
              components: close.length ? [{ type: 1, components: close }] : [],
              allowed_mentions: { parse: [] },
            });
          })
      );
      return json({ type: 6 });
    }
  } catch (e) {
    console.error(e);
    return reply(D1_NOTE);
  }
  return reply("未対応の操作です。");
}

// ---------- 4. cron: 判断がないまま元のタイムアウトの終了時刻を過ぎたら、申し立て中ロールを外す ----------
// 外せなかったとき(botの権限不足・ロールの位置など)は、毎分やり直さず ROLE_RETRY_MS おきに試す(role_retry_at)。最初に失敗したときだけログに出す
// やり直しのために timeout_until をずらしてはいけない(却下のときは timeout_until までタイムアウトし直すため)
const ROLE_RETRY_MS = 60 * 60_000;
const ROLE_REASON = "/warn: 異議申し立て中の期間(元のタイムアウト)が終わったため";

export async function scheduled(env, budget) {
  if (budget.left < 3) return;
  const now = Date.now();
  let rows;
  let retryCol = true;
  try {
    ({ results: rows } = await env.DB.prepare(
      "SELECT warning_id, guild_id, user_id, role_id, role_retry_at FROM warn_appeals WHERE role_id IS NOT NULL AND timeout_until <= ?1 AND (role_retry_at IS NULL OR role_retry_at <= ?1) LIMIT 10"
    )
      .bind(now)
      .all());
  } catch {
    // 009-warn-appeal-retry.sql が未適用なら、これまでどおり(失敗しても毎分やり直す)
    retryCol = false;
    try {
      ({ results: rows } = await env.DB.prepare("SELECT warning_id, guild_id, user_id, role_id FROM warn_appeals WHERE role_id IS NOT NULL AND timeout_until <= ? LIMIT 10").bind(now).all());
    } catch {
      return; // 008-warn-appeal.sql も未適用
    }
  }
  for (const a of rows) {
    if (budget.left < 2) break;
    budget.left--;
    const r = await dc(env, `/guilds/${a.guild_id}/members/${a.user_id}/roles/${a.role_id}`, { method: "DELETE", headers: audit(ROLE_REASON) });
    // いない・外し済み(404)も外れたとみなす
    if (r.ok || r.status === 404) {
      await clearRole(env, a.warning_id);
      continue;
    }
    if (!retryCol) continue;
    await env.DB.prepare("UPDATE warn_appeals SET role_retry_at = ? WHERE warning_id = ?").bind(now + ROLE_RETRY_MS, a.warning_id).run();
    if (a.role_retry_at != null || budget.left < 2) continue;
    const logId = await logChannelOf(env, a.guild_id, await loadWc(env, a.guild_id));
    if (!logId) continue;
    budget.left--;
    await send(env, logId, {
      embeds: [
        {
          title: `⚠️ 申し立て中ロールを外せませんでした(警告 #${a.warning_id})`,
          description: `<@${a.user_id}> から <@&${a.role_id}> を外せませんでした(${r.status})。botの「ロールの管理」権限と、<@&${a.role_id}> がbotのロールより下にあるか確認してください。1時間おきに試します(手動で外してもかまいません)。`,
          color: 0xed4245,
          timestamp: new Date().toISOString(),
        },
      ],
      allowed_mentions: { parse: [] },
    }).catch(() => {});
  }
}

// ---------- 申し立て中ロールの制限(パネルから) ----------
// 対象: テキスト・ボイス・カテゴリ・アナウンス・ステージ・フォーラム・メディア(チケットのチャンネルは除く。スレッドは親チャンネルに従う)
const TYPES = new Set([0, 2, 4, 5, 13, 15, 16]);
const isTarget = (c) => TYPES.has(c.type) && !c.name?.startsWith("ticket-");
const covered = (c, rid) => {
  const o = (c.permission_overwrites ?? []).find((x) => x.id === rid);
  return Boolean(o) && (BigInt(o.deny) & APPEAL_DENY) === APPEAL_DENY && (BigInt(o.allow) & APPEAL_DENY) === 0n;
};

// まだ制限していないチャンネルの数 { total, missing } か { error }(Discord API 1回)
export async function coverage(env, gid, rid) {
  const r = await dc(env, `/guilds/${gid}/channels`);
  if (!r.ok) return { error: r.status };
  const list = (await r.json()).filter(isTarget);
  return { total: list.length, missing: list.filter((c) => !covered(c, rid)).length };
}

// 制限していないチャンネルに、申し立て中ロールの拒否を足す(ほかの権限の上書きはそのまま)。1回で limit 件まで
// 戻り値: { done, failed: [status], rest } か { error }
// reason: 監査ログの理由(Anti-Nuke の隔離ロールでも使う)
export async function applyAppealRole(env, gid, rid, who, limit = 40, reason = `/secure panel(警告): 申し立て中ロールの制限 (${who})`) {
  const r = await dc(env, `/guilds/${gid}/channels`);
  if (!r.ok) return { error: r.status };
  const todo = (await r.json()).filter((c) => isTarget(c) && !covered(c, rid));
  let done = 0;
  const failed = [];
  for (const c of todo.slice(0, limit)) {
    const o = (c.permission_overwrites ?? []).find((x) => x.id === rid);
    const res = await dc(env, `/channels/${c.id}/permissions/${rid}`, {
      method: "PUT",
      headers: audit(reason),
      body: JSON.stringify({ type: 0, allow: String(BigInt(o?.allow ?? 0) & ~APPEAL_DENY), deny: String(BigInt(o?.deny ?? 0) | APPEAL_DENY) }),
    });
    if (res.ok) done++;
    else failed.push(res.status);
  }
  return { done, failed, rest: Math.max(0, todo.length - limit) };
}

// チケットの動作: パネルのボタン → モーダル → 専用チャンネル。閉じるとログ(と添付ファイル)をログチャンネルに送ってから削除する
// 設定は /secure panel のチケットの編集パネル(panel.js)で行う。このモジュールにスラッシュコマンドはない(/ticket は /secure panel のチケット に移行した)
// 送信済みのパネルのボタン(ticket_open など)を動かし続けるため、custom_id の先頭は ticket_ のまま
// KV: ticket:cfg:<guild> = 設定(config.js) / ticket:cd:<guild>:<user> = クールタイム終了時刻(TTL付き)
//     ticket:open:<guild>:<user> = 開いているチケットのチャンネルIDの配列(JSON。同時に開ける数の制限用。KV.list を使わずに済むよう1キーにまとめている)
//     ticket:lock:<guild>:<user> = 起票処理中の目印(連打・同時送信の対策。60秒で自動消滅)
//     ticket:closing:<channel> = 閉じる処理中の目印(連打対策。60秒で自動消滅)
import { dc, send, fetchHistory, editOriginal } from "../../lib/discord.js";
import { json, reply, canManage } from "../../lib/interactions.js";
import { secureLog } from "../secure/store.js";
import { PERM, loadTc, str, colorOf, label, textInput, modalValues } from "./config.js";
import { handlePanel } from "./panel.js";

// この機能のボタン・モーダルの custom_id の先頭(チケット以外の機能と被らないようにする)
//   ticket_open / ticket_submit / ticket_close:<作成者> … チケットの利用者向け
//   ticket_p:… / ticket_m:… / ticket_edit_panel / ticket_edit_form … 管理者向けの編集パネル(panel.js)
export const prefix = "ticket_";

const cdKey = (gid, uid) => `ticket:cd:${gid}:${uid}`;
const openKey = (gid, uid) => `ticket:open:${gid}:${uid}`;
const lockKey = (gid, uid) => `ticket:lock:${gid}:${uid}`;
const closingKey = (chId) => `ticket:closing:${chId}`;

// 開いているチケットのチャンネルID一覧(その人の分)
async function loadOpen(env, gid, uid) {
  try {
    const a = JSON.parse((await env.KV.get(openKey(gid, uid))) || "[]");
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}
// 空になったらキーごと消す
const saveOpen = (env, gid, uid, ids) =>
  ids.length ? env.KV.put(openKey(gid, uid), JSON.stringify(ids)) : env.KV.delete(openKey(gid, uid));

// ---------- ボタン・モーダル ----------
export async function handleComponent(i, env, ctx) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  const id = i.data.custom_id ?? "";

  if (id.startsWith("ticket_p:") || id.startsWith("ticket_m:") || id === "ticket_edit_panel" || id === "ticket_edit_form") {
    return handlePanel(i, env, ctx);
  }
  if (i.type === 3) {
    if (id === "ticket_open") return onOpen(i, env);
    if (id.startsWith("ticket_close:")) return onClose(i, env, ctx);
  }
  if (i.type === 5 && id === "ticket_submit") {
    ctx.waitUntil(createTicket(i, env).catch((e) => editOriginal(i, `失敗しました(${e.message})`)));
    return json({ type: 5, data: { flags: 64 } });
  }
  return reply("未対応の操作です。");
}

// 上限に届いたときだけ、手動で消されたチャンネルが残っていないかを確かめて掃除する
async function checkLimits(env, cfg, gid, uid) {
  const [cdRaw, open] = await Promise.all([
    cfg.cooldownMin > 0 ? env.KV.get(cdKey(gid, uid)) : null,
    loadOpen(env, gid, uid),
  ]);
  const until = Number(cdRaw);
  if (cfg.cooldownMin > 0 && until > Date.now()) return `クールタイム中です。あと約${Math.ceil((until - Date.now()) / 60000)}分お待ちください。`;

  if (open.length < cfg.maxOpen) return null;

  const checks = await Promise.all(open.map((chId) => dc(env, `/channels/${chId}`)));
  const alive = open.filter((_, n) => checks[n].status !== 404);
  if (alive.length !== open.length) await saveOpen(env, gid, uid, alive);
  if (alive.length >= cfg.maxOpen) return `同時に開けるチケットは${cfg.maxOpen}件までです。いま開いているチケットを先に閉じてください。`;
  return null;
}

async function onOpen(i, env) {
  const cfg = await loadTc(env, i.guild_id);
  if (!cfg.logChannelId) return reply("チケットの設定がまだ終わっていません。管理者に連絡してください。");
  const problem = await checkLimits(env, cfg, i.guild_id, i.member.user.id);
  if (problem) return reply(problem);

  const f = cfg.form;
  return json({
    type: 9,
    data: {
      custom_id: "ticket_submit",
      title: f.modalTitle,
      components: [
        label(f.subjectLabel, textInput("subject", { max: 100 })),
        label(f.bodyLabel, textInput("body", { style: 2, max: 1500 })),
        ...(cfg.useFile ? [label(f.fileLabel, { type: 19, custom_id: "files", min_values: 0, max_values: 3, required: false })] : []),
      ],
    },
  });
}

// 添付ファイルをダウンロードして、アップロード用のフォームにまとめる(リンクだけだと期限切れになるため)
// 件数と合計サイズの上限を超えるものは飛ばす
async function packFiles(files, { maxFiles = 10, maxBytes = 8 * 1024 * 1024 } = {}) {
  const form = new FormData();
  const meta = [];
  let total = 0;
  for (const f of files) {
    if (meta.length >= maxFiles) break;
    if (total + (f.size ?? 0) > maxBytes) continue;
    const res = await fetch(f.url).catch(() => null);
    if (!res?.ok) continue;
    const buf = await res.arrayBuffer();
    if (total + buf.byteLength > maxBytes) continue;
    total += buf.byteLength;
    form.append(`files[${meta.length}]`, new Blob([buf], { type: f.content_type ?? "" }), f.filename);
    meta.push({ id: meta.length, filename: f.filename });
  }
  return { form, meta };
}

// ファイル付きのメッセージを送る。{ ok, sent(送れた件数) } を返す
async function postFiles(env, chId, content, files, opts) {
  const { form, meta } = await packFiles(files, opts);
  if (!meta.length) return { ok: false, sent: 0 };
  form.append("payload_json", JSON.stringify({ content, attachments: meta, allowed_mentions: { parse: [] } }));
  const r = await dc(env, `/channels/${chId}/messages`, { method: "POST", body: form });
  return { ok: r.ok, sent: meta.length };
}

// チケット用チャンネルを作る。カテゴリや対応ロールが無効(削除済み・満杯など)で400になったときは、
// それを外してやり直す。成功なら { ch, staff, notes }、失敗なら { error } を返す
async function openChannel(env, i, cfg, { name, topic }) {
  const gid = i.guild_id;
  const uid = i.member.user.id;
  let parent = cfg.categoryId;
  let staff = cfg.staffRoleId;
  const notes = [];
  let error;

  for (let attempt = 0; attempt < 3; attempt++) {
    // @everyone からは見えないようにして、本人・bot・対応ロールだけ許可する
    const r = await dc(env, `/guilds/${gid}/channels`, {
      method: "POST",
      body: JSON.stringify({
        name,
        type: 0,
        topic,
        ...(parent ? { parent_id: parent } : {}),
        permission_overwrites: [
          { id: gid, type: 0, deny: "1024" },
          { id: uid, type: 1, allow: PERM },
          { id: i.application_id, type: 1, allow: PERM },
          ...(staff ? [{ id: staff, type: 0, allow: PERM }] : []),
        ],
      }),
    });
    if (r.ok) return { ch: await r.json(), staff, notes };

    const err = await r.json().catch(() => ({}));
    error = { status: r.status, message: err.message };
    if (r.status === 400 && parent) {
      parent = null;
      notes.push("⚠️ 設定されたカテゴリが使えなかった(削除済み・満杯など)ため、カテゴリなしで作成しました。管理者は /ticket config で見直してください。");
      continue;
    }
    if (r.status === 400 && staff) {
      staff = null;
      notes.push("⚠️ 対応ロールが見つからなかったため、担当者には見えない状態です。管理者は /ticket config で見直してください。");
      continue;
    }
    break;
  }
  return { error };
}

// 連打・同時送信で上限をすり抜けないよう、処理中の目印を置いてから作る
// (KVは原子的ではないので、ごく短い時間の完全な同時送信までは防げない)
async function createTicket(i, env) {
  const lock = lockKey(i.guild_id, i.member.user.id);
  if (await env.KV.get(lock)) return editOriginal(i, "直前のチケット作成を処理中です。数秒おいてからもう一度お試しください。");
  await env.KV.put(lock, "1", { expirationTtl: 60 });
  try {
    return await buildTicket(i, env);
  } finally {
    await env.KV.delete(lock).catch(() => {});
  }
}

async function buildTicket(i, env) {
  const gid = i.guild_id;
  const user = i.member.user;
  const uid = user.id;
  const cfg = await loadTc(env, gid);

  const problem = await checkLimits(env, cfg, gid, uid);
  if (problem) return editOriginal(i, problem);

  const v = modalValues(i);
  const subject = str(v.subject) || "(件名なし)";
  const body = str(v.body);
  const files = (v.files ?? []).map((id) => i.data.resolved?.attachments?.[id]).filter(Boolean).slice(0, 3);
  const base = (user.username ?? "").toLowerCase().replace(/[^a-z0-9_-]/g, "") || uid.slice(-4);
  // 同じ人が複数開いても見分けられるよう、短い識別子を付ける
  const suffix = Date.now().toString(36).slice(-4);

  const made = await openChannel(env, i, cfg, { name: `ticket-${base}-${suffix}`.slice(0, 90), topic: `チケット: ${subject}`.slice(0, 1000) });
  if (made.error) {
    const { status, message } = made.error;
    const hint =
      status === 403
        ? "botに「チャンネルの管理」「チャンネルを見る」「メッセージを送信」「埋め込みリンク」「ファイルを添付」「メッセージ履歴を読む」権限があるか確認してください(カテゴリを指定している場合は、そのカテゴリでも許可が必要です)。"
        : "";
    return editOriginal(i, `チャンネルを作れませんでした(${status}${message ? `: ${message}` : ""})。${hint}`);
  }
  const { ch, staff, notes } = made;

  // ここから先で失敗したら、中途半端なチャンネルを残さないよう削除してからエラーにする
  try {
    const m = await send(env, ch.id, {
      content: [cfg.form.welcome.replaceAll("{user}", `<@${uid}>`), staff ? `<@&${staff}>` : ""].filter(Boolean).join("\n"),
      allowed_mentions: { users: [uid], roles: staff ? [staff] : [] },
      embeds: [
        {
          title: subject.slice(0, 256),
          description: body.slice(0, 4000),
          color: colorOf(cfg.panel.color),
          author: { name: user.global_name ?? user.username, ...(user.avatar ? { icon_url: `https://cdn.discordapp.com/avatars/${uid}/${user.avatar}.png` } : {}) },
          timestamp: new Date().toISOString(),
        },
      ],
      components: [{ type: 1, components: [{ type: 2, style: 4, label: "チケットを閉じる", custom_id: `ticket_close:${uid}` }] }],
    });
    if (!m.ok) throw new Error(`最初のメッセージを送れませんでした(${m.status})。botに「メッセージを送信」「埋め込みリンク」権限があるか確認してください`);

    if (files.length) {
      const sent = await postFiles(env, ch.id, "添付された画像", files, { maxFiles: 3 });
      if (!sent.ok) await send(env, ch.id, { content: files.map((f) => f.url).join("\n") });
    }

    // 開いているチケットの一覧に追加する(ここまでの確認で最新を読んでいるが、念のため読み直す)
    const open = await loadOpen(env, gid, uid);
    await saveOpen(env, gid, uid, [...open.filter((x) => x !== ch.id), ch.id]);
    if (cfg.cooldownMin > 0) {
      await env.KV.put(cdKey(gid, uid), String(Date.now() + cfg.cooldownMin * 60000), { expirationTtl: Math.max(60, cfg.cooldownMin * 60) });
    }
  } catch (e) {
    await dc(env, `/channels/${ch.id}`, { method: "DELETE" }).catch(() => {});
    throw e;
  }
  await secureLog(env, gid, { title: "🎫 チケット作成", description: `<#${ch.id}> を <@${uid}> が作成しました\n件名: ${subject.slice(0, 200)}`, color: 0x5865f2 });
  return editOriginal(i, [`チケットを作成しました: <#${ch.id}>`, ...notes].join("\n"));
}

// ---------- 閉じる(ログをtxtで送ってから削除) ----------
async function onClose(i, env, ctx) {
  const ownerId = i.data.custom_id.split(":")[1];
  const cfg = await loadTc(env, i.guild_id);
  const isStaff = cfg.staffRoleId && i.member.roles?.includes(cfg.staffRoleId);
  if (!(i.member.user.id === ownerId || isStaff || canManage(i))) {
    return reply("このチケットを閉じられるのは、作成者か担当者だけです。");
  }
  if (!cfg.logChannelId) return reply("ログチャンネルが未設定のため閉じられません。管理者が /ticket config log: で設定してください。");

  // ボタンの連打でログが二重に送られないようにする
  const key = closingKey(i.channel_id);
  if (await env.KV.get(key)) return reply("すでに閉じる処理中です。少しお待ちください。");
  await env.KV.put(key, "1", { expirationTtl: 60 });

  ctx.waitUntil(
    closeTicket(i, env, cfg, ownerId)
      .catch((e) => editOriginal(i, `失敗しました(${e.message})。チャンネルは削除していません。`))
      .finally(() => env.KV.delete(key).catch(() => {}))
  );
  return reply("ログを保存して、このチャンネルを削除します…");
}

const stamp = (m) => new Date(m.timestamp).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", hour12: false });

function logLine(m) {
  const parts = [
    m.content,
    ...(m.embeds ?? []).map((e) => [e.title, e.description].filter(Boolean).join(" / ")),
    ...(m.attachments ?? []).map((a) => `[添付] ${a.url}`),
  ].filter(Boolean);
  return `[${stamp(m)}] ${m.author.global_name ?? m.author.username}: ${parts.join(" | ")}`;
}

// ログを送れなかった理由に合わせた案内
function logFailMessage(status) {
  const why =
    status === 404
      ? "ログチャンネルが見つかりません。管理者が /ticket config log: で設定し直してください。"
      : status === 403
        ? "ログチャンネルでのbotの権限(メッセージ送信・ファイル添付)を確認してください。"
        : "ログチャンネルでのbotの権限を確認してください。";
  return `ログを送れなかったので、チャンネルは削除していません(${status})。${why}`;
}

async function closeTicket(i, env, cfg, ownerId) {
  const chId = i.channel_id;
  const name = i.channel?.name ?? "ticket";
  const msgs = (await fetchHistory(env, chId, 10)).reverse(); // 新しい順 → 古い順(最大1000件)
  const filename = `${name}-${chId}.txt`;

  const form = new FormData();
  form.append("files[0]", new Blob([msgs.map(logLine).join("\n")], { type: "text/plain" }), filename);
  form.append(
    "payload_json",
    JSON.stringify({
      embeds: [
        {
          title: `チケットログ #${name}`,
          color: 0x5865f2,
          fields: [
            { name: "作成者", value: `<@${ownerId}>`, inline: true },
            { name: "閉じた人", value: `<@${i.member.user.id}>`, inline: true },
            { name: "メッセージ数", value: String(msgs.length), inline: true },
          ],
          timestamp: new Date().toISOString(),
        },
      ],
      attachments: [{ id: 0, filename }],
      allowed_mentions: { parse: [] },
    })
  );
  const r = await dc(env, `/channels/${cfg.logChannelId}/messages`, { method: "POST", body: form });
  // ログを保存できなかったときは、会話が消えないようにチャンネルを残す
  if (!r.ok) return editOriginal(i, logFailMessage(r.status));

  // チャンネルを消すと添付ファイルのURLが切れるので、画像などはログチャンネルに保存し直す(できる範囲で)
  try {
    const atts = msgs.flatMap((m) => m.attachments ?? []);
    if (atts.length) {
      const saved = await postFiles(env, cfg.logChannelId, `#${name} の添付ファイル`, atts);
      if (saved.ok && saved.sent < atts.length) {
        await send(env, cfg.logChannelId, { content: `#${name}: 他${atts.length - saved.sent}件の添付は、容量・件数の都合で保存できませんでした。`, allowed_mentions: { parse: [] } });
      }
    }
  } catch (e) {
    console.error(e);
  }

  const d = await dc(env, `/channels/${chId}`, { method: "DELETE" });
  // 削除に失敗したときは、チャンネルが残っているので開いているチケットの記録も残す
  if (!d.ok && d.status !== 404) {
    return editOriginal(i, `ログは保存しましたが、チャンネルを削除できませんでした(${d.status})。botに「チャンネルの管理」権限があるか確認してください。権限を直してからもう一度閉じるか、手動で削除してください。`);
  }
  const open = await loadOpen(env, i.guild_id, ownerId);
  if (open.includes(chId)) await saveOpen(env, i.guild_id, ownerId, open.filter((x) => x !== chId));
  // 会話ログはチケットのログチャンネルに送り済み。セキュリティログには閉じた記録だけ送る(同じチャンネルなら送らない)
  await secureLog(
    env,
    i.guild_id,
    { title: "🎫 チケットを閉じました", description: `#${name}(作成者 <@${ownerId}>、閉じた人 <@${i.member.user.id}>)\nログ: <#${cfg.logChannelId}>`, color: 0x99aab5 },
    { skipChannel: cfg.logChannelId }
  );
}

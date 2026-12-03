// /ticket カテゴリ: パネルのボタン → モーダル → 専用チャンネル。閉じるとログ(と添付ファイル)をログチャンネルに送ってから削除する
// 機能の入口。worker.js は features/index.js の一覧からここを呼ぶ(prefix で始まる custom_id のボタン・モーダルもここへ)
// KV: ticket:cfg:<guild> = 設定 / ticket:cd:<guild>:<user> = クールタイム終了時刻(TTL付き)
//     ticket:open:<guild>:<user> = 開いているチケットのチャンネルIDの配列(JSON。同時に開ける数の制限用。KV.list を使わずに済むよう1キーにまとめている)
//     ticket:lock:<guild>:<user> = 起票処理中の目印(連打・同時送信の対策。60秒で自動消滅)
//     ticket:closing:<channel> = 閉じる処理中の目印(連打対策。60秒で自動消滅)
import { dc, send, fetchHistory } from "../../lib/discord.js";
import { json, reply, canManage } from "../../lib/interactions.js";

export { command } from "./command.js";
// この機能のボタン・モーダルの custom_id の先頭(チケット以外の機能と被らないようにする)
export const prefix = "ticket_";

const API = "https://discord.com/api/v10";
// 専用チャンネルで許可する権限: 見る・送信・埋め込み・ファイル添付・履歴を読む
const PERM = "117760";

const DEFAULTS = {
  categoryId: null,
  logChannelId: null,
  staffRoleId: null,
  cooldownMin: 5,
  maxOpen: 1,
  useFile: true,
  panel: { title: "おらチケット開けっ、チケット開けんだよホラ", description: "下のボタンからチケットを作成できるゾ\n無駄なチケット作成はやめてくれよ...(絶望)", color: "#5865F2", button: "チケットを作る", image: "" },
  form: {
    modalTitle: "チケットを作成",
    subjectLabel: "件名",
    bodyLabel: "内容",
    fileLabel: "画像(任意)",
    welcome: "{user} チケットを作成しました。担当者が来るまでお待ちください。",
  },
};

// /ticket config clear: で解除できる項目(選択肢の値 → 設定のキー)
const CLEARABLE = { category: "categoryId", log: "logChannelId", staff: "staffRoleId" };

const cfgKey = (gid) => `ticket:cfg:${gid}`;
const cdKey = (gid, uid) => `ticket:cd:${gid}:${uid}`;
const openKey = (gid, uid) => `ticket:open:${gid}:${uid}`;
const lockKey = (gid, uid) => `ticket:lock:${gid}:${uid}`;
const closingKey = (chId) => `ticket:closing:${chId}`;

async function loadTc(env, gid) {
  const s = JSON.parse((await env.KV.get(cfgKey(gid))) || "{}");
  return { ...DEFAULTS, ...s, panel: { ...DEFAULTS.panel, ...s.panel }, form: { ...DEFAULTS.form, ...s.form } };
}
const saveTc = (env, gid, cfg) => env.KV.put(cfgKey(gid), JSON.stringify(cfg));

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

const str = (v) => String(v ?? "").trim();
const colorOf = (s) => {
  const n = parseInt(String(s).replace("#", ""), 16);
  return Number.isNaN(n) ? 0x5865f2 : n & 0xffffff;
};

// モーダル用の部品(Label で包む形式)
const label = (text, component) => ({ type: 18, label: text, component });
const textInput = (id, { style = 1, value, required = true, max } = {}) => ({
  type: 4,
  custom_id: id,
  style,
  required,
  ...(value ? { value } : {}),
  ...(max ? { max_length: max } : {}),
});

// 送信されたモーダルの値を { custom_id: 値 } にする(ファイルは添付IDの配列)
function modalValues(i) {
  const out = {};
  for (const row of i.data.components ?? []) {
    const c = row.component ?? row.components?.[0];
    if (c) out[c.custom_id] = c.values ?? c.value;
  }
  return out;
}

const patchOriginal = (i, content) =>
  fetch(`${API}/webhooks/${i.application_id}/${i.token}/messages/@original`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content: content.slice(0, 1900), allowed_mentions: { parse: [] } }),
  });

// 設定したカテゴリ・ログチャンネル・対応ロールがまだ存在するか調べる(消えていたら true)
async function findMissing(env, gid, cfg) {
  const get = (path) => dc(env, path).catch(() => null);
  const [cat, log, roles] = await Promise.all([
    cfg.categoryId ? get(`/channels/${cfg.categoryId}`) : null,
    cfg.logChannelId ? get(`/channels/${cfg.logChannelId}`) : null,
    cfg.staffRoleId ? get(`/guilds/${gid}/roles`) : null,
  ]);
  let staff = false;
  if (roles?.ok) staff = !(await roles.json()).some((r) => r.id === cfg.staffRoleId);
  return { category: cat?.status === 404, log: log?.status === 404, staff };
}

// ---------- /ticket コマンド(要「サーバーの管理」権限) ----------
export async function handleCommand(i, env) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  if (!canManage(i)) return reply("このコマンドには「サーバーの管理」権限が必要です。");

  const gid = i.guild_id;
  const sub = i.data.options?.find((o) => o.type === 1);
  const o = Object.fromEntries((sub?.options ?? []).map((x) => [x.name, x.value]));
  const cfg = await loadTc(env, gid);

  switch (sub?.name) {
    case "panel": {
      const r = await send(env, o.channel, panelMessage(cfg));
      if (!r.ok) {
        return reply(`パネルを送れませんでした(${r.status})。botにそのチャンネルの「チャンネルを見る」「メッセージを送信」「埋め込みリンク」権限があるか確認してください。`);
      }
      const lines = ["パネルを送信しました。"];
      if (!cfg.logChannelId) lines.push("⚠️ ログチャンネルが未設定です。/ticket config log: で設定しないとチケットを作れません。");
      return reply(lines.join("\n"));
    }
    case "config": {
      if ("category" in o) cfg.categoryId = o.category;
      if ("log" in o) cfg.logChannelId = o.log;
      if ("staff" in o) cfg.staffRoleId = o.staff;
      if ("cooldown" in o) cfg.cooldownMin = o.cooldown;
      if ("max_open" in o) cfg.maxOpen = o.max_open;
      if ("file" in o) cfg.useFile = o.file;
      if (o.clear && CLEARABLE[o.clear]) cfg[CLEARABLE[o.clear]] = null;
      const changed = Object.keys(o).length > 0;
      if (changed) await saveTc(env, gid, cfg);

      const bad = await findMissing(env, gid, cfg);
      const gone = (flag) => (flag ? " ⚠️ 見つかりません(/ticket config clear: で解除できます)" : "");
      return reply(
        [
          changed ? "設定を更新しました。" : "現在の設定です。",
          `カテゴリ: ${cfg.categoryId ? `<#${cfg.categoryId}>${gone(bad.category)}` : "未設定"}`,
          `ログチャンネル: ${cfg.logChannelId ? `<#${cfg.logChannelId}>${gone(bad.log)}` : "⚠️ 未設定(未設定だとチケットを作れません)"}`,
          `対応ロール: ${cfg.staffRoleId ? `<@&${cfg.staffRoleId}>${gone(bad.staff)}` : "未設定"}`,
          `クールタイム: ${cfg.cooldownMin ? `${cfg.cooldownMin}分` : "なし"}`,
          `同時に開ける数: ${cfg.maxOpen}`,
          `画像添付欄: ${cfg.useFile ? "あり" : "なし"}`,
        ].join("\n")
      );
    }
    case "edit":
      return json(o.target === "form" ? formModal(cfg) : panelModal(cfg));
    default:
      return reply("未対応のコマンドです。");
  }
}

function panelMessage(cfg) {
  const p = cfg.panel;
  return {
    embeds: [{ title: p.title, description: p.description, color: colorOf(p.color), ...(p.image ? { image: { url: p.image } } : {}) }],
    components: [{ type: 1, components: [{ type: 2, style: 1, label: p.button, custom_id: "ticket_open" }] }],
  };
}

// 今の値を入れた状態で編集モーダルを開く
function panelModal(cfg) {
  const p = cfg.panel;
  return {
    type: 9,
    data: {
      custom_id: "ticket_edit_panel",
      title: "パネルの編集",
      components: [
        label("タイトル", textInput("title", { value: p.title, max: 256 })),
        label("説明文", textInput("description", { style: 2, value: p.description, max: 1000 })),
        label("色(例 #5865F2)", textInput("color", { value: p.color, max: 7 })),
        label("ボタンの文字", textInput("button", { value: p.button, max: 80 })),
        label("画像URL(任意)", textInput("image", { value: p.image, required: false, max: 500 })),
      ],
    },
  };
}

function formModal(cfg) {
  const f = cfg.form;
  return {
    type: 9,
    data: {
      custom_id: "ticket_edit_form",
      title: "フォームの編集",
      components: [
        label("フォームのタイトル", textInput("modalTitle", { value: f.modalTitle, max: 45 })),
        label("件名欄の名前", textInput("subjectLabel", { value: f.subjectLabel, max: 45 })),
        label("内容欄の名前", textInput("bodyLabel", { value: f.bodyLabel, max: 45 })),
        label("画像欄の名前", textInput("fileLabel", { value: f.fileLabel, max: 45 })),
        label("チケット内の最初の文({user}で本人にメンション)", textInput("welcome", { style: 2, value: f.welcome, max: 1000 })),
      ],
    },
  };
}

// ---------- ボタン・モーダル ----------
export async function handleComponent(i, env, ctx) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  const id = i.data.custom_id ?? "";

  if (i.type === 3) {
    if (id === "ticket_open") return onOpen(i, env);
    if (id.startsWith("ticket_close:")) return onClose(i, env, ctx);
  }
  if (i.type === 5) {
    if (id === "ticket_submit") {
      ctx.waitUntil(createTicket(i, env).catch((e) => patchOriginal(i, `失敗しました(${e.message})`)));
      return json({ type: 5, data: { flags: 64 } });
    }
    if (id === "ticket_edit_panel" || id === "ticket_edit_form") return onEdit(i, env, id);
  }
  return reply("未対応の操作です。");
}

async function onEdit(i, env, id) {
  if (!canManage(i)) return reply("「サーバーの管理」権限が必要です。");
  const v = modalValues(i);
  const cfg = await loadTc(env, i.guild_id);
  if (id === "ticket_edit_panel") {
    const image = str(v.image);
    cfg.panel = { title: str(v.title), description: str(v.description), color: str(v.color), button: str(v.button), image: image.startsWith("http") ? image : "" };
  } else {
    cfg.form = { modalTitle: str(v.modalTitle), subjectLabel: str(v.subjectLabel), bodyLabel: str(v.bodyLabel), fileLabel: str(v.fileLabel), welcome: str(v.welcome) };
  }
  await saveTc(env, i.guild_id, cfg);
  return reply(
    id === "ticket_edit_panel"
      ? "保存しました。すでに送ったパネルは変わらないので、反映するには /ticket panel でもう一度送ってください。"
      : "保存しました。次にチケットを作るときから反映されます。"
  );
}

// クールタイムと同時数の確認。問題があれば本人に見せる文章を返す
// 普段(上限に届いていないとき)はKVの読み取り2回だけで、Discord APIは呼ばない。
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
  const r = await fetch(`${API}/channels/${chId}/messages`, { method: "POST", headers: { Authorization: `Bot ${env.DISCORD_TOKEN}` }, body: form });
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
  if (await env.KV.get(lock)) return patchOriginal(i, "直前のチケット作成を処理中です。数秒おいてからもう一度お試しください。");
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
  if (problem) return patchOriginal(i, problem);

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
    return patchOriginal(i, `チャンネルを作れませんでした(${status}${message ? `: ${message}` : ""})。${hint}`);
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
  return patchOriginal(i, [`チケットを作成しました: <#${ch.id}>`, ...notes].join("\n"));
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
      .catch((e) => patchOriginal(i, `失敗しました(${e.message})。チャンネルは削除していません。`))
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
  const r = await fetch(`${API}/channels/${cfg.logChannelId}/messages`, { method: "POST", headers: { Authorization: `Bot ${env.DISCORD_TOKEN}` }, body: form });
  // ログを保存できなかったときは、会話が消えないようにチャンネルを残す
  if (!r.ok) return patchOriginal(i, logFailMessage(r.status));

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
    return patchOriginal(i, `ログは保存しましたが、チャンネルを削除できませんでした(${d.status})。botに「チャンネルの管理」権限があるか確認してください。権限を直してからもう一度閉じるか、手動で削除してください。`);
  }
  const open = await loadOpen(env, i.guild_id, ownerId);
  if (open.includes(chId)) await saveOpen(env, i.guild_id, ownerId, open.filter((x) => x !== chId));
}

// /channelrole カテゴリ: チャンネルごとに、ロールが「見られる・送信できる(allow)」「見られるが送信できない(read-only)」「見えない(deny)」を設定する
//   /channelrole panel : チャット上のダッシュボード(セレクトメニュー)で、複数のチャンネル×複数のロールをまとめて設定する
//   /channelrole set   : 1チャンネル×1ロールをすばやく設定する
//   /channelrole show  : チャンネルの現在の状態を見る
// 実体はチャンネルの「権限の上書き」(Discord側が正本)。ダッシュボードの選択中の内容だけ、D1(cr_sessions)に一時保存する
import { json, reply } from "../../lib/interactions.js";
import { allowed, applyMode, describeOverwrites, loadChannel, loadFail, LABEL, MEANING, MODE_OPTIONS } from "./core.js";
import { getSession, patchSession } from "./store.js";

export { command } from "./command.js";

const API = "https://discord.com/api/v10";
export const prefix = "cr:"; // ダッシュボードの部品の custom_id の先頭

// 一度に適用できる件数(チャンネル×ロール)。Workerのリクエストあたりの外部呼び出し上限を超えないようにする
const MAX_CHANNELS = 10;
const MAX_ROLES = 5;
const MAX_PAIRS = 20;
const CH_TYPES = [0, 2, 4, 5, 13, 15];

const R = (ids) => ids.map((id) => `<@&${id}>`).join(" ");

// ---------- ダッシュボードの見た目 ----------
const ready = (st) => Boolean(st.mode && st.channels.length && st.roles.length);

function components(st) {
  const withDefaults = (ids, type) => (ids.length ? { default_values: ids.map((id) => ({ id, type })) } : {});
  return [
    {
      type: 1,
      components: [
        { type: 8, custom_id: "cr:ch", placeholder: `対象のチャンネル(最大${MAX_CHANNELS})`, min_values: 1, max_values: MAX_CHANNELS, channel_types: CH_TYPES, ...withDefaults(st.channels, "channel") },
      ],
    },
    {
      type: 1,
      components: [{ type: 6, custom_id: "cr:role", placeholder: `対象のロール(最大${MAX_ROLES})`, min_values: 1, max_values: MAX_ROLES, ...withDefaults(st.roles, "role") }],
    },
    {
      type: 1,
      components: [{ type: 3, custom_id: "cr:mode", placeholder: "モードを選択", options: MODE_OPTIONS.map((o) => ({ ...o, default: o.value === st.mode })) }],
    },
    {
      type: 1,
      components: [
        { type: 2, style: 3, custom_id: "cr:apply", label: "適用", disabled: !ready(st) },
        { type: 2, style: 2, custom_id: "cr:show", label: "現在の設定を確認", disabled: !st.channels.length },
        { type: 2, style: 2, custom_id: "cr:clear", label: "選択をクリア" },
      ],
    },
  ];
}

// ダッシュボードのメッセージ本体(選択中の内容 + 任意の結果・注意書き)
function view(st, note = "") {
  const lines = [
    "**チャンネルロール ダッシュボード**",
    `チャンネル: ${st.channels.length ? st.channels.map((c) => `<#${c}>`).join(" ") : "(未選択)"}`,
    `ロール: ${st.roles.length ? R(st.roles) : "(未選択)"}`,
    `モード: ${st.mode ? `${LABEL[st.mode]} — ${MEANING[st.mode]}` : "(未選択)"}`,
  ];
  if (ready(st)) lines.push(`→ 「適用」で ${st.channels.length}チャンネル × ${st.roles.length}ロール = ${st.channels.length * st.roles.length}件を設定します。`);
  if (note) lines.push("", note);
  return { content: lines.join("\n").slice(0, 1990), allowed_mentions: { parse: [] }, components: components(st) };
}

// ---------- スラッシュコマンド ----------
// 3秒を超えそうな処理は、先に「考え中」を返して、あとから本文を書き換える
function deferred(i, ctx, fn) {
  ctx.waitUntil(
    (async () => {
      let msg;
      try {
        msg = await fn();
      } catch (e) {
        msg = `失敗しました（${e.message}）`;
      }
      await fetch(`${API}/webhooks/${i.application_id}/${i.token}/messages/@original`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: String(msg).slice(0, 1900), allowed_mentions: { parse: [] } }),
      });
    })()
  );
  return json({ type: 5, data: { flags: 64 } });
}

export async function handleCommand(i, env, ctx) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  if (!allowed(i)) return reply("このコマンドには、「チャンネルの管理」と「ロールの管理」の両方(または管理者権限)が必要です。");

  const sub = i.data.options?.[0];
  const o = Object.fromEntries((sub?.options ?? []).map((x) => [x.name, x.value]));
  switch (sub?.name) {
    case "panel":
      return json({ type: 4, data: { ...view({ channels: [], roles: [], mode: null }), flags: 64 } });
    case "set":
      return deferred(i, ctx, () => setOne(i, env, o));
    case "show":
      return deferred(i, ctx, () => showOne(i, env, o));
    default:
      return reply("未対応のコマンドです。");
  }
}

async function setOne(i, env, o) {
  const { ch, error } = await loadChannel(env, i.guild_id, o.channel);
  if (!ch) return loadFail(error);
  const res = await applyMode(i, env, ch, o.role, o.mode);
  if (!res.ok) return res.error;
  return [
    `<#${ch.id}> の <@&${o.role}> を ${LABEL[o.mode]} にしました。`,
    MEANING[o.mode],
    ch.type === 4 ? "※ カテゴリの設定は、「カテゴリと同期」しているチャンネルにも反映されます。" : "",
    res.botNote ? "※ bot自身がこのチャンネルを見られなくならないよう、bot用の閲覧許可も付けました。" : "",
  ]
    .filter(Boolean)
    .join("\n");
}

async function showOne(i, env, o) {
  const { ch, error } = await loadChannel(env, i.guild_id, o.channel);
  if (!ch) return loadFail(error);
  const lines = describeOverwrites(ch, i.guild_id);
  return lines.length ? [`<#${ch.id}> のロール別の権限:`, ...lines].join("\n") : `<#${ch.id}> には、このコマンドで設定される権限の上書きはありません。`;
}

// ---------- ダッシュボードの操作(セレクトメニュー・ボタン) ----------
// 適用・確認は時間がかかるので、先に「変更なし」で応答(type 6)して、あとからダッシュボードのメッセージを書き換える
function later(i, ctx, st, work) {
  ctx.waitUntil(
    (async () => {
      let note;
      try {
        note = await work();
      } catch (e) {
        console.error(e);
        note = `失敗しました（${e.message}）`;
      }
      await fetch(`${API}/webhooks/${i.application_id}/${i.token}/messages/@original`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(view(st, note)),
      });
    })()
  );
  return json({ type: 6 });
}

export async function handleComponent(i, env, ctx) {
  if (!i.guild_id || !allowed(i)) return reply("この操作には、「チャンネルの管理」と「ロールの管理」の両方(または管理者権限)が必要です。");
  const mid = i.message?.id;
  const id = i.data.custom_id;

  // 選択の変更: 変えた項目だけ保存して、最新の状態でメッセージを書き換える(type 7)
  const patches = {
    "cr:ch": () => ({ channels: i.data.values ?? [] }),
    "cr:role": () => ({ roles: i.data.values ?? [] }),
    "cr:mode": () => ({ mode: i.data.values?.[0] ?? null }),
    "cr:clear": () => ({ channels: [], roles: [], mode: null }),
  };
  if (patches[id]) {
    await patchSession(env, mid, patches[id]());
    return json({ type: 7, data: view(await getSession(env, mid)) });
  }

  const st = await getSession(env, mid);
  const gid = i.guild_id;

  if (id === "cr:apply") {
    const pairs = st.channels.length * st.roles.length;
    if (!ready(st)) return json({ type: 7, data: view(st, "⚠️ チャンネル・ロール・モードをすべて選んでください。") });
    if (pairs > MAX_PAIRS) return json({ type: 7, data: view(st, `⚠️ 一度に設定できるのは${MAX_PAIRS}件までです(今回は${pairs}件)。選択を減らすか、分けて適用してください。`) });
    return later(i, ctx, st, async () => {
      const memo = {};
      const lines = [];
      const errors = new Set();
      let botNote = false;
      for (const chId of st.channels) {
        const { ch, error } = await loadChannel(env, gid, chId);
        if (!ch) {
          lines.push(`❌ <#${chId}>`);
          errors.add(loadFail(error));
          continue;
        }
        const ok = [];
        const ng = [];
        for (const roleId of st.roles) {
          const res = await applyMode(i, env, ch, roleId, st.mode, memo);
          if (res.ok) {
            ok.push(roleId);
            botNote ||= res.botNote;
          } else {
            ng.push(roleId);
            errors.add(res.error);
          }
        }
        if (ok.length) lines.push(`✅ <#${ch.id}> ${R(ok)}`);
        if (ng.length) lines.push(`❌ <#${ch.id}> ${R(ng)}`);
      }
      return [
        `**実行結果: ${LABEL[st.mode]}**`,
        ...lines,
        ...errors,
        botNote ? "※ bot自身がチャンネルを見られなくならないよう、bot用の閲覧許可も付けました。" : "",
      ]
        .filter(Boolean)
        .join("\n");
    });
  }

  if (id === "cr:show") {
    if (!st.channels.length) return json({ type: 7, data: view(st, "⚠️ チャンネルを選んでください。") });
    return later(i, ctx, st, async () => {
      const out = ["**現在の設定**"];
      for (const chId of st.channels) {
        const { ch, error } = await loadChannel(env, gid, chId);
        if (!ch) {
          out.push(`<#${chId}>: ${loadFail(error)}`);
          continue;
        }
        const lines = describeOverwrites(ch, gid, st.roles); // ロールを選んでいればそのロールだけ、未選択なら設定されているものすべて
        out.push(`<#${ch.id}>`, ...(lines.length ? lines.map((l) => `　${l}`) : ["　(このコマンドで設定される権限の上書きなし)"]));
      }
      const text = out.join("\n");
      return text.length > 1400 ? `${text.slice(0, 1380)}\n…(長いので省略)` : text;
    });
  }

  return reply("未対応の操作です。");
}

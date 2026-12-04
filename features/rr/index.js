// /rr カテゴリ: リアクションロール。設定は /rr dashboard のダッシュボードで行う
//   ・メッセージIDごとに、絵文字 → { 付与するロール(複数), 外すロール(複数) } を割り当てる
//   ・排他ロールグループ: 同じグループのロールは1つだけ持てる。最後に取ったものを残し、以前のものは外す
// リアクションの検知はGateway(Render)→ realtime.js、保存はD1(store.js)。ダッシュボードの選択中の内容は rr_sessions に一時保存する
import { dc } from "../../lib/discord.js";
import { json, reply, canManage } from "../../lib/interactions.js";
import { parseEmoji } from "./emoji.js";
import {
  getPanel,
  upsertPanel,
  bindingsOf,
  upsertBinding,
  removeBinding,
  clearPanel,
  panelsOf,
  panelMessageIds,
  groupsOf,
  setGroupExact,
  deleteGroup,
  getSession,
  patchSession,
} from "./store.js";

export { command } from "./command.js";
export { handleGatewayEvent } from "./realtime.js";
export const prefix = "rr:"; // ダッシュボードの部品の custom_id の先頭

const API = "https://discord.com/api/v10";
const MAX_BINDINGS = 20; // Discordは1つのメッセージに付けられる絵文字が20種類まで
const MAX_LIST = 24; // セレクトメニューの選択肢は25個まで(1つは「新規」用)
const MAX_ROLES = 10; // 1つの絵文字で付与・削除できるロールの数(それぞれ)
const NEW = "__new__";

// Gateway(Render)が転送前の絞り込みに使う一覧: { messageIds: [...] }(割り当てがあるメッセージだけ転送すれば足りる)
export async function gatewayTargets(env) {
  return { messageIds: await panelMessageIds(env) };
}

// Gatewayに一覧の取り直しを頼む(設定を変えた直後から反応するように。失敗しても、Gateway側が定期的に取り直す)
async function pokeGateway(env) {
  if (!env.GATEWAY_HEALTH_URL || !env.GATEWAY_SECRET) return;
  try {
    await fetch(new URL("/refresh", env.GATEWAY_HEALTH_URL), {
      method: "POST",
      headers: { authorization: `Bearer ${env.GATEWAY_SECRET}` },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {}
}

// ---------- 小さな道具 ----------
const R = (ids) => ids.map((id) => `<@&${id}>`).join(" ");
const describe = (b) => [b.add.length ? `付与 ${R(b.add)}` : "", b.remove.length ? `外す ${R(b.remove)}` : ""].filter(Boolean).join(" / ") || "(ロールなし)";
const linkOf = (gid, cid, mid) => (cid ? `https://discord.com/channels/${gid}/${cid}/${mid}` : `メッセージ ${mid}`);
// セレクトメニューの文字(カスタム絵文字は <:name:id> のままだと読みにくいので :name: にする)
const plain = (label) => String(label ?? "").replace(/^<a?:(\w+):\d+>$/, ":$1:");
const cut = (s, n = 100) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const LINK = /^https?:\/\/(?:\w+\.)?discord(?:app)?\.com\/channels\/(\d+)\/(\d+)\/(\d+)\/?$/;
// メッセージリンク → { channelId, messageId }。IDだけのときは、ダッシュボードを開いたチャンネルのメッセージとみなす
function parseMessage(i, s) {
  const t = String(s ?? "").trim();
  const m = t.match(LINK);
  if (m) return m[1] === i.guild_id ? { channelId: m[2], messageId: m[3] } : null;
  return /^\d{15,25}$/.test(t) ? { channelId: i.channel_id, messageId: t } : null;
}

// モーダル(入力欄1つ)と、その送信値
const modal = (custom_id, title, label, { placeholder, max = 100 } = {}) => ({
  type: 9,
  data: {
    custom_id,
    title,
    components: [{ type: 18, label, component: { type: 4, custom_id: "v", style: 1, required: true, max_length: max, ...(placeholder ? { placeholder } : {}) } }],
  },
});
function modalValue(i) {
  for (const row of i.data.components ?? []) {
    const c = row.component ?? row.components?.[0];
    if (c?.custom_id === "v") return String(c.value ?? "").trim();
  }
  return "";
}

// 指定したロールを付与・削除できるか調べる。errors は設定できない理由、warns は設定はできるが動かない理由
async function roleProblems(env, gid, ids) {
  if (!ids.length) return { errors: [], warns: [] };
  const [rr, mr] = await Promise.all([dc(env, `/guilds/${gid}/roles`), dc(env, `/guilds/${gid}/members/${env.DISCORD_APP_ID}`)]);
  if (!rr.ok || !mr.ok) return { errors: [], warns: ["⚠️ ロールの位置を確認できませんでした。botの「ロールの管理」権限と、botのロールの位置を確認してください。"] };
  const roles = new Map((await rr.json()).map((r) => [r.id, r]));
  const me = await mr.json();
  const top = Math.max(0, ...me.roles.map((id) => roles.get(id)?.position ?? 0));
  const errors = [];
  const warns = [];
  for (const id of ids) {
    const r = roles.get(id);
    if (!r) errors.push(`<@&${id}> が見つかりません。`);
    else if (id === gid) errors.push("@everyone は指定できません。");
    else if (r.managed) errors.push(`<@&${id}> はbotや連携サービスが管理するロールなので、付与・削除できません。`);
    else if (r.position >= top) warns.push(`⚠️ <@&${id}> はbotのロールと同じか上にあるため、付与・削除できません。サーバー設定 → ロール で、botのロールを上に移動してください。`);
  }
  return { errors, warns };
}

// ---------- ダッシュボードの見た目 ----------
const withDefaults = (ids) => (ids.length ? { default_values: ids.map((id) => ({ id, type: "role" })) } : {});
const button = (custom_id, label, style, disabled = false) => ({ type: 2, style, custom_id, label, disabled });

// メッセージごとの割り当て画面
async function mainView(env, gid, st, note) {
  const all = await panelsOf(env, gid);
  const shown = all.slice(0, MAX_LIST);
  const cur = all.find((p) => p.messageId === st.target);
  const bindings = cur?.bindings ?? [];
  const saved = bindings.find((b) => b.key === st.emojiKey);
  const unsavedTarget = st.target && !cur;

  // ---- 本文 ----
  const lines = ["**リアクションロール ダッシュボード**"];
  if (all.length) {
    lines.push(`登録済みのメッセージ(${all.length}件)`);
    all.forEach((p, n) => lines.push(`${n + 1}. ${linkOf(gid, p.channelId, p.messageId)} ${p.bindings.map((b) => b.label).join(" ")}`));
    if (all.length > MAX_LIST) lines.push(`※ メニューには先頭の${MAX_LIST}件だけ表示されます。`);
  } else {
    lines.push("登録済みのメッセージはまだありません。1つ目のメニューの「新しいメッセージを登録」から始めてください。");
  }
  if (st.target) {
    lines.push("", `**対象**: ${linkOf(gid, st.targetChannel ?? cur?.channelId, st.target)}`);
    if (bindings.length) bindings.forEach((b) => lines.push(`　${b.label} → ${describe(b)}`));
    else lines.push("　(割り当てはまだありません。2つ目のメニューから絵文字を追加してください)");
  }
  if (st.emojiKey) {
    lines.push(
      "",
      `**編集中**: ${st.emojiLabel}${saved ? "" : "(未保存)"}`,
      `　付与: ${st.add.length ? R(st.add) : "なし"}`,
      `　外す: ${st.remove.length ? R(st.remove) : "なし"}`,
      "　→ 3つ目・4つ目のメニューでロールを選び、「保存」を押してください。"
    );
  }
  if (note) lines.push("", note);

  // ---- メニュー ----
  const msgOptions = shown.map((p, n) => ({
    label: cut(`${n + 1}. メッセージ …${p.messageId.slice(-6)}`),
    value: p.messageId,
    description: cut(`${p.bindings.length}件: ${p.bindings.map((b) => plain(b.label)).join(" ")}`),
    default: p.messageId === st.target,
  }));
  if (unsavedTarget) msgOptions.unshift({ label: cut(`メッセージ …${st.target.slice(-6)}(割り当てなし)`), value: st.target, default: true });
  msgOptions.push({ label: "➕ 新しいメッセージを登録", value: NEW, description: "メッセージリンク(またはID)を入力します" });

  let emojiMenu;
  if (!st.target) {
    emojiMenu = { type: 3, custom_id: "rr:emoji", placeholder: "先にメッセージを選んでください", disabled: true, options: [{ label: "-", value: "none" }] };
  } else {
    const opts = bindings.map((b) => ({
      label: cut(plain(b.label)),
      value: b.key,
      description: cut(`付与${b.add.length} / 外す${b.remove.length}`),
      default: b.key === st.emojiKey,
    }));
    if (st.emojiKey && !saved) opts.unshift({ label: cut(`${plain(st.emojiLabel)}(未保存)`), value: st.emojiKey, default: true });
    if (bindings.length < MAX_BINDINGS) opts.push({ label: "➕ 新しい絵文字を追加", value: NEW, description: "絵文字を入力します" });
    emojiMenu = { type: 3, custom_id: "rr:emoji", placeholder: "絵文字を選択(編集・追加)", options: opts };
  }

  const noEmoji = !st.emojiKey;
  return {
    content: cut(lines.join("\n"), 1990),
    allowed_mentions: { parse: [] },
    components: [
      { type: 1, components: [{ type: 3, custom_id: "rr:msg", placeholder: "対象のメッセージを選択", options: msgOptions }] },
      { type: 1, components: [emojiMenu] },
      {
        type: 1,
        components: [{ type: 6, custom_id: "rr:add", placeholder: noEmoji ? "付与するロール(先に絵文字を選択)" : "付与するロール", min_values: 0, max_values: MAX_ROLES, disabled: noEmoji, ...withDefaults(st.add) }],
      },
      {
        type: 1,
        components: [{ type: 6, custom_id: "rr:rm", placeholder: noEmoji ? "外すロール(先に絵文字を選択)" : "外すロール", min_values: 0, max_values: MAX_ROLES, disabled: noEmoji, ...withDefaults(st.remove) }],
      },
      {
        type: 1,
        components: [
          button("rr:save", "保存", 3, noEmoji),
          button("rr:del", "この絵文字を削除", 4, !saved),
          button("rr:clear", "メッセージの割り当てを全削除", 4, !cur),
          button("rr:gview", "排他グループ", 2),
        ],
      },
    ],
  };
}

// 排他ロールグループの画面
async function groupView(env, gid, st, note) {
  const groups = await groupsOf(env, gid);
  const byName = new Map();
  for (const [role, g] of groups) byName.set(g, [...(byName.get(g) ?? []), role]);
  const names = [...byName.keys()].sort();
  const exists = st.groupName && byName.has(st.groupName);

  const lines = [
    "**排他ロールグループ**",
    "同じグループのロールは、リアクションで1つだけ持てます(最後に取ったものが残り、以前のものは外れます)。",
    "※ 手動や他のbotでのロール付与には、排他は効きません。",
    "",
  ];
  if (names.length) names.forEach((g) => lines.push(`${g}: ${R(byName.get(g))}`));
  else lines.push("グループはまだありません。メニューの「新しいグループを作成」から作れます。");
  if (st.groupName) lines.push("", `**編集中**: ${st.groupName}${exists ? "" : "(未保存)"}`, `　ロール: ${st.groupRoles.length ? R(st.groupRoles) : "なし"}`, "　→ ロールを選んで「保存」を押してください。");
  if (note) lines.push("", note);

  const opts = names.slice(0, MAX_LIST).map((g) => ({ label: cut(g), value: g, description: `${byName.get(g).length}ロール`, default: g === st.groupName }));
  if (st.groupName && !exists) opts.unshift({ label: cut(`${st.groupName}(未保存)`), value: st.groupName, default: true });
  opts.push({ label: "➕ 新しいグループを作成", value: NEW, description: "グループ名を入力します" });

  const noGroup = !st.groupName;
  return {
    content: cut(lines.join("\n"), 1990),
    allowed_mentions: { parse: [] },
    components: [
      { type: 1, components: [{ type: 3, custom_id: "rr:g", placeholder: "グループを選択", options: opts }] },
      {
        type: 1,
        components: [{ type: 6, custom_id: "rr:groles", placeholder: noGroup ? "グループのロール(先にグループを選択)" : "グループのロール", min_values: 0, max_values: 25, disabled: noGroup, ...withDefaults(st.groupRoles) }],
      },
      {
        type: 1,
        components: [button("rr:gsave", "保存", 3, noGroup), button("rr:gdel", "グループを削除", 4, !exists), button("rr:back", "戻る", 2)],
      },
    ],
  };
}

const render = (env, gid, st, note = "") => (st.view === "group" ? groupView(env, gid, st, note) : mainView(env, gid, st, note));

// ---------- /rr dashboard(要「サーバーの管理」権限) ----------
export async function handleCommand(i, env) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  if (!canManage(i)) return reply("このコマンドには「サーバーの管理」権限が必要です。");
  const sub = i.data.options?.[0]?.name;
  if (sub !== "dashboard") return reply("未対応のコマンドです。");
  const st = await getSession(env, null); // 空の状態
  return json({ type: 4, data: { ...(await render(env, i.guild_id, st)), flags: 64 } });
}

// ---------- ダッシュボードの操作 ----------
const editOriginal = (i, body) =>
  fetch(`${API}/webhooks/${i.application_id}/${i.token}/messages/@original`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

// 時間がかかる操作は、先に「変更なし」で応答(type 6)して、あとからダッシュボードを書き換える
function later(i, env, ctx, work) {
  ctx.waitUntil(
    (async () => {
      let note;
      try {
        note = await work();
      } catch (e) {
        console.error(e);
        note = `失敗しました（${e.message}）`;
      }
      const st = await getSession(env, i.message?.id);
      await editOriginal(i, await render(env, i.guild_id, st, note));
    })()
  );
  return json({ type: 6 });
}

const RESET_EMOJI = { emojiKey: null, emojiLabel: null, add: [], remove: [] };

export async function handleComponent(i, env, ctx) {
  if (!i.guild_id || !canManage(i)) return reply("この操作には「サーバーの管理」権限が必要です。");
  const gid = i.guild_id;
  const id = i.data.custom_id ?? "";

  // 全削除の確認(ダッシュボードとは別の確認用メッセージ)
  if (id.startsWith("rr:clearok:")) return confirmClear(i, env, ctx, id.slice("rr:clearok:".length));
  if (id === "rr:clearno") return json({ type: 7, data: { content: "キャンセルしました。", components: [] } });

  const mid = i.message?.id;
  let st = await getSession(env, mid);
  // 変えた項目を保存して、ダッシュボードをすぐ書き換える(type 7)
  const update = async (patch, note = "") => {
    if (patch) {
      await patchSession(env, mid, patch);
      st = { ...st, ...patch };
    }
    return json({ type: 7, data: await render(env, gid, st, note) });
  };
  const v = i.data.values?.[0];

  switch (id) {
    // ---- メッセージの選択・登録 ----
    case "rr:msg": {
      if (v === NEW) return json(modal("rr:m_msg", "メッセージを登録", "メッセージリンク(またはこのチャンネルのメッセージID)", { placeholder: "https://discord.com/channels/...", max: 200 }));
      if (v === st.target) return update(null);
      const p = await getPanel(env, v);
      if (!p || p.guild_id !== gid) return update(null, "⚠️ そのメッセージの登録が見つかりませんでした。");
      return update({ target: v, targetChannel: p.channel_id, ...RESET_EMOJI });
    }
    case "rr:m_msg": {
      const t = parseMessage(i, modalValue(i));
      if (!t) return update(null, "⚠️ メッセージは、このサーバーのメッセージリンクか、ダッシュボードを開いたチャンネルのメッセージIDで指定してください。");
      const known = await getPanel(env, t.messageId);
      if (known && known.guild_id !== gid) return update(null, "⚠️ そのメッセージは、別のサーバーで使われています。");
      if (known) return update({ target: t.messageId, targetChannel: known.channel_id, ...RESET_EMOJI }, "登録済みのメッセージを開きました。");
      const r = await dc(env, `/channels/${t.channelId}/messages/${t.messageId}`);
      if (!r.ok) {
        const why =
          r.status === 404
            ? "メッセージが見つかりません。別のチャンネルのメッセージは、IDではなくメッセージリンクで指定してください。"
            : r.status === 403
              ? "botに、そのチャンネルの「チャンネルを見る」「メッセージ履歴を読む」権限があるか確認してください。"
              : "";
        return update(null, `⚠️ メッセージを確認できませんでした(${r.status})。${why}`);
      }
      return update({ target: t.messageId, targetChannel: t.channelId, ...RESET_EMOJI }, "メッセージを選びました。2つ目のメニューから絵文字を追加してください。");
    }

    // ---- 絵文字の選択・追加 ----
    case "rr:emoji": {
      if (v === NEW) return json(modal("rr:m_emoji", "絵文字を追加", "絵文字(通常の絵文字、またはbotが使えるカスタム絵文字)", { placeholder: "例: 🔴  または  <:name:123456789>", max: 100 }));
      if (v === st.emojiKey) return update(null);
      const b = st.target ? (await bindingsOf(env, st.target)).find((x) => x.key === v) : null;
      if (!b) return update(null, "⚠️ その絵文字の割り当てが見つかりませんでした。");
      return update({ emojiKey: b.key, emojiLabel: b.label, add: b.add, remove: b.remove });
    }
    case "rr:m_emoji": {
      if (!st.target) return update(null, "⚠️ 先にメッセージを選んでください。");
      const e = parseEmoji(modalValue(i));
      if (!e) return update(null, "⚠️ 絵文字を読み取れませんでした。通常の絵文字か、カスタム絵文字を1つ入力してください(カスタム絵文字は、チャット欄で `\\:name:` と送ると <:name:id> の形で確認できます)。");
      const b = (await bindingsOf(env, st.target)).find((x) => x.key === e.key);
      if (b) return update({ emojiKey: b.key, emojiLabel: b.label, add: b.add, remove: b.remove }, "その絵文字はすでに割り当てがあるので、編集として開きました。");
      return update({ emojiKey: e.key, emojiLabel: e.label, add: [], remove: [] }, "ロールを選んで「保存」を押してください。");
    }

    // ---- ロールの選択 ----
    case "rr:add":
      return update({ add: i.data.values ?? [] });
    case "rr:rm":
      return update({ remove: i.data.values ?? [] });

    // ---- 保存・削除 ----
    case "rr:save":
      return later(i, env, ctx, () => saveBinding(env, gid, st));
    case "rr:del":
      return later(i, env, ctx, async () => {
        if (!st.target || !st.emojiKey) return "⚠️ 削除する絵文字を選んでください。";
        const p = await getPanel(env, st.target);
        if (!p || p.guild_id !== gid) return "⚠️ そのメッセージの登録が見つかりませんでした。";
        await removeBinding(env, st.target, st.emojiKey);
        const api = parseEmoji(st.emojiLabel)?.api;
        if (api) await dc(env, `/channels/${p.channel_id}/messages/${st.target}/reactions/${api}/@me`, { method: "DELETE" }).catch(() => {});
        await patchSession(env, i.message?.id, RESET_EMOJI);
        await pokeGateway(env);
        return `削除しました: ${st.emojiLabel}`;
      });
    case "rr:clear": {
      // 取り返しがつかないので、別メッセージで確認する
      const p = st.target ? await getPanel(env, st.target) : null;
      if (!p || p.guild_id !== gid) return update(null, "⚠️ 割り当てのあるメッセージを選んでください。");
      return json({
        type: 4,
        data: {
          flags: 64,
          content: `${linkOf(gid, p.channel_id, st.target)} の割り当てをすべて削除します。よろしいですか?(ダッシュボードは削除後に選び直してください)`,
          allowed_mentions: { parse: [] },
          components: [{ type: 1, components: [button(`rr:clearok:${st.target}`, "すべて削除", 4), button("rr:clearno", "キャンセル", 2)] }],
        },
      });
    }

    // ---- 排他グループ ----
    case "rr:gview":
      return update({ view: "group" });
    case "rr:back":
      return update({ view: "main" });
    case "rr:g": {
      if (v === NEW) return json(modal("rr:m_group", "グループを作成", "グループ名", { placeholder: "例: 色、学年", max: 40 }));
      if (v === st.groupName) return update(null);
      const roles = [...(await groupsOf(env, gid))].filter(([, g]) => g === v).map(([r]) => r);
      return update({ groupName: v, groupRoles: roles });
    }
    case "rr:m_group": {
      const name = modalValue(i).toLowerCase().slice(0, 40);
      if (!name) return update(null, "⚠️ グループ名を入力してください。");
      const roles = [...(await groupsOf(env, gid))].filter(([, g]) => g === name).map(([r]) => r);
      return update({ groupName: name, groupRoles: roles }, roles.length ? "同じ名前のグループがあるので、編集として開きました。" : "ロールを選んで「保存」を押してください。※ グループ名は小文字にそろえて保存します。");
    }
    case "rr:groles":
      return update({ groupRoles: i.data.values ?? [] });
    case "rr:gsave":
      return later(i, env, ctx, () => saveGroup(env, gid, st));
    case "rr:gdel":
      if (!st.groupName) return update(null);
      await deleteGroup(env, gid, st.groupName);
      return update({ groupName: null, groupRoles: [] }, `グループ「${st.groupName}」を削除しました。`);

    default:
      return reply("未対応の操作です。");
  }
}

// 絵文字の割り当てを保存して、botがその絵文字のリアクションを付ける
async function saveBinding(env, gid, st) {
  if (!st.target || !st.emojiKey) return "⚠️ メッセージと絵文字を選んでください。";
  const { add, remove } = st;
  if (!add.length && !remove.length) return "⚠️ 付与するロールか外すロールを1つ以上選んでください。";
  const both = add.filter((r) => remove.includes(r));
  if (both.length) return `⚠️ 同じロールを「付与」と「外す」の両方には指定できません: ${R(both)}`;

  // 同じグループのロールを2つ以上同時に付与する割り当ては、排他ルールと矛盾するので作らせない
  const groups = await groupsOf(env, gid);
  const seen = new Map();
  for (const r of add) {
    const g = groups.get(r);
    if (!g) continue;
    if (seen.has(g)) return `⚠️ グループ「${g}」のロール(${R([seen.get(g), r])})は、同時に付与できません。`;
    seen.set(g, r);
  }

  const known = await getPanel(env, st.target);
  if (known && known.guild_id !== gid) return "⚠️ そのメッセージは、別のサーバーで使われています。";
  const channelId = known?.channel_id ?? st.targetChannel;
  if (!channelId) return "⚠️ メッセージのチャンネルがわかりません。メッセージを登録し直してください。";

  const { errors, warns } = await roleProblems(env, gid, [...add, ...remove]);
  if (errors.length) return errors.join("\n");

  const bs = await bindingsOf(env, st.target);
  if (!bs.some((b) => b.key === st.emojiKey) && bs.length >= MAX_BINDINGS) return `⚠️ 1つのメッセージに割り当てられる絵文字は${MAX_BINDINGS}種類までです。`;

  // 先にbotがリアクションを付ける(メッセージの存在・絵文字・権限の確認も兼ねる。付いていれば何も起きない)
  const emoji = parseEmoji(st.emojiLabel);
  if (!emoji) return "⚠️ 絵文字を読み取れませんでした。絵文字を選び直してください。";
  const rx = await dc(env, `/channels/${channelId}/messages/${st.target}/reactions/${emoji.api}/@me`, { method: "PUT" });
  if (!rx.ok) {
    const why =
      rx.status === 404
        ? "メッセージが見つかりません(削除された可能性があります)。"
        : rx.status === 403
          ? "botに、そのチャンネルの「チャンネルを見る」「メッセージ履歴を読む」「リアクションの追加」権限があるか確認してください。"
          : rx.status === 400
            ? "この絵文字は使えません。別のサーバーのカスタム絵文字は、botがそのサーバーにいないと使えません。"
            : "";
    return `⚠️ リアクションを付けられませんでした(${rx.status})。${why}`;
  }

  await upsertPanel(env, gid, channelId, st.target);
  await upsertBinding(env, st.target, { key: st.emojiKey, label: st.emojiLabel, add, remove });
  await pokeGateway(env);

  const lines = [`✅ 保存しました: ${st.emojiLabel} → ${describe({ add, remove })}`];
  const g = [...new Set(add.map((r) => groups.get(r)).filter(Boolean))];
  if (g.length) lines.push(`排他グループ: ${g.join("、")}(同じグループの他のロールは、このリアクションで外れます)`);
  return [...lines, ...warns].join("\n");
}

// グループのロールを、選んだロールだけにする
async function saveGroup(env, gid, st) {
  if (!st.groupName) return "⚠️ グループを選んでください。";
  if (!st.groupRoles.length) return "⚠️ ロールを1つ以上選んでください(グループを消すときは「グループを削除」)。";
  const { errors, warns } = await roleProblems(env, gid, st.groupRoles);
  if (errors.length) return errors.join("\n");

  const before = await groupsOf(env, gid);
  const moved = st.groupRoles.filter((r) => before.has(r) && before.get(r) !== st.groupName);
  await setGroupExact(env, gid, st.groupName, st.groupRoles);

  // 同じグループのロールを2つ以上同時に付与する割り当てがあれば知らせる(リアクション時は最後の1つだけ付与される)
  const inGroup = new Set(st.groupRoles);
  const conflicts = (await panelsOf(env, gid)).flatMap((p) =>
    p.bindings.filter((b) => b.add.filter((r) => inGroup.has(r)).length >= 2).map((b) => `${linkOf(gid, p.channelId, p.messageId)} ${b.label}`)
  );

  return [
    `✅ グループ「${st.groupName}」を保存しました: ${R(st.groupRoles)}`,
    moved.length ? `※ ${R(moved)} は別のグループから移動しました。` : "",
    conflicts.length ? `⚠️ 次の割り当ては、このグループのロールを2つ以上付与します(リアクション時は最後の1つだけ付与されます):\n${conflicts.join("\n")}` : "",
    ...warns,
  ]
    .filter(Boolean)
    .join("\n");
}

// 確認メッセージの「すべて削除」: 割り当てを消して、botのリアクションも外す(ほかの人のリアクションは残る)
function confirmClear(i, env, ctx, target) {
  ctx.waitUntil(
    (async () => {
      let msg;
      try {
        const p = await getPanel(env, target);
        if (!p || p.guild_id !== i.guild_id) {
          msg = "すでに削除されています。";
        } else {
          const bs = await bindingsOf(env, target);
          await clearPanel(env, target);
          for (const b of bs) {
            const api = parseEmoji(b.label)?.api;
            if (api) await dc(env, `/channels/${p.channel_id}/messages/${target}/reactions/${api}/@me`, { method: "DELETE" }).catch(() => {});
          }
          await pokeGateway(env);
          msg = `割り当てを${bs.length}件削除しました。ダッシュボードでメッセージを選び直してください。`;
        }
      } catch (e) {
        msg = `失敗しました（${e.message}）`;
      }
      await editOriginal(i, { content: msg, components: [], allowed_mentions: { parse: [] } });
    })()
  );
  return json({ type: 6 });
}

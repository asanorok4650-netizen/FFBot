// /rr カテゴリ: リアクションロール
//   ・1つのリアクションで、複数ロールの付与と削除を同時に行える(/rr add の add1〜 / remove1〜)
//   ・排他ロールグループ: 同じグループのロールは1つだけ持てる。最後に取ったものを残し、以前のものは外す(/rr group)
// 設定はスラッシュコマンド(Worker)、リアクションの検知はGateway(Render)→ realtime.js、保存はD1(store.js)
import { dc, send } from "../../lib/discord.js";
import { json, reply, canManage } from "../../lib/interactions.js";
import { parseEmoji } from "./emoji.js";
import { getPanel, upsertPanel, getBinding, bindingsOf, upsertBinding, removeBinding, clearPanel, panelsOf, panelMessageIds, groupsOf, setGroup, unsetGroup } from "./store.js";

export { command } from "./command.js";
export { handleGatewayEvent } from "./realtime.js";

const API = "https://discord.com/api/v10";
const MAX_BINDINGS = 20; // Discordは1つのメッセージに付けられる絵文字が20種類まで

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

// ---------- 入力の読み取り ----------
const LINK = /^https?:\/\/(?:\w+\.)?discord(?:app)?\.com\/channels\/(\d+)\/(\d+)\/(\d+)\/?$/;

// メッセージIDまたはリンク → { channelId(リンクのときだけ), messageId }。このサーバーのものでなければ null
function parseMessage(i, s) {
  const t = String(s ?? "").trim();
  const m = t.match(LINK);
  if (m) return m[1] === i.guild_id ? { channelId: m[2], messageId: m[3] } : null;
  return /^\d{15,25}$/.test(t) ? { channelId: null, messageId: t } : null;
}

// "add1", "add2"... のようなオプションの値を集める(重複は除く)
const pick = (o, prefix) => [
  ...new Set(
    Object.keys(o)
      .filter((k) => k.startsWith(prefix) && /^\d+$/.test(k.slice(prefix.length)))
      .sort()
      .map((k) => o[k])
  ),
];

const R = (ids) => ids.map((id) => `<@&${id}>`).join(" ");
const describe = (b) => [b.add.length ? `付与 ${R(b.add)}` : "", b.remove.length ? `外す ${R(b.remove)}` : ""].filter(Boolean).join(" / ");
const linkOf = (gid, cid, mid) => `<https://discord.com/channels/${gid}/${cid}/${mid}>`;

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

// 指定したロールを付与・削除できるか調べる。errors は設定できない理由、warns は設定はできるが動かない理由
async function roleProblems(env, gid, ids) {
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

// ---------- /rr コマンド(要「サーバーの管理」権限) ----------
export async function handleCommand(i, env, ctx) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  if (!canManage(i)) return reply("このコマンドには「サーバーの管理」権限が必要です。");

  const top = i.data.options?.[0];
  const inGroup = top?.type === 2; // /rr group ... はサブコマンドグループ
  const sub = inGroup ? top.options?.[0] : top;
  const o = Object.fromEntries((sub?.options ?? []).map((x) => [x.name, x.value]));

  switch (inGroup ? `group ${sub?.name}` : sub?.name) {
    case "panel":
      return panel(i, env, o);
    case "add":
      return add(i, env, ctx, o);
    case "remove":
      return removeOne(i, env, ctx, o);
    case "clear":
      return clearAll(i, env, ctx, o);
    case "list":
      return listAll(i, env);
    case "group set":
      return groupSet(i, env, ctx, o);
    case "group unset":
      return groupUnset(i, env, ctx, o);
    case "group list":
      return groupList(i, env);
    default:
      return reply("未対応のコマンドです。");
  }
}

async function panel(i, env, o) {
  const r = await send(env, o.channel, {
    embeds: [{ title: o.title ?? "ロールを選択", description: o.description ?? "リアクションを押すとロールが付きます。", color: 0x5865f2 }],
  });
  if (!r.ok) return reply(`パネルを送れませんでした(${r.status})。botにそのチャンネルの「チャンネルを見る」「メッセージを送信」「埋め込みリンク」権限があるか確認してください。`);
  const m = await r.json();
  return reply([`パネルを送信しました: ${linkOf(i.guild_id, o.channel, m.id)}`, "このリンクを /rr add の message に貼ると、リアクションとロールを割り当てられます。"].join("\n"));
}

// 割り当てを追加(または上書き)して、botがそのリアクションを付ける
async function add(i, env, ctx, o) {
  const gid = i.guild_id;
  const emoji = parseEmoji(o.emoji);
  if (!emoji) return reply("絵文字を読み取れませんでした。通常の絵文字か、botが使えるカスタム絵文字を1つ指定してください。");
  const target = parseMessage(i, o.message);
  if (!target) return reply("メッセージは、IDか、このサーバーのメッセージリンクで指定してください。");

  const addRoles = pick(o, "add");
  const removeRoles = pick(o, "remove");
  if (!addRoles.length && !removeRoles.length) return reply("付与するロール(add1〜)か、外すロール(remove1〜)を1つ以上指定してください。");
  const both = addRoles.filter((r) => removeRoles.includes(r));
  if (both.length) return reply(`同じロールを「付与」と「外す」の両方には指定できません: ${R(both)}`);

  // 同じグループのロールを2つ以上同時に付与する割り当ては、排他ルールと矛盾するので作らせない
  const groups = await groupsOf(env, gid);
  const seen = new Map();
  for (const r of addRoles) {
    const g = groups.get(r);
    if (!g) continue;
    if (seen.has(g)) return reply(`グループ「${g}」のロール(${R([seen.get(g), r])})は、同時に付与できません。`);
    seen.set(g, r);
  }

  return deferred(i, ctx, async () => {
    const known = await getPanel(env, target.messageId);
    if (known && known.guild_id !== gid) return "そのメッセージは、別のサーバーで使われています。";
    const channelId = target.channelId ?? known?.channel_id ?? i.channel_id;

    const { errors, warns } = await roleProblems(env, gid, [...addRoles, ...removeRoles]);
    if (errors.length) return errors.join("\n");

    if (!(await getBinding(env, target.messageId, emoji.key)) && (await bindingsOf(env, target.messageId)).length >= MAX_BINDINGS) {
      return `1つのメッセージに割り当てられる絵文字は${MAX_BINDINGS}種類までです。`;
    }

    // 先にbotがリアクションを付ける(メッセージの存在・絵文字・権限の確認も兼ねる)
    const rx = await dc(env, `/channels/${channelId}/messages/${target.messageId}/reactions/${emoji.api}/@me`, { method: "PUT" });
    if (!rx.ok) {
      const why =
        rx.status === 404
          ? "メッセージが見つかりません。別のチャンネルのメッセージは、IDではなくメッセージリンクで指定してください。"
          : rx.status === 403
            ? "botに、そのチャンネルの「チャンネルを見る」「メッセージ履歴を読む」「リアクションの追加」権限があるか確認してください。"
            : rx.status === 400
              ? "この絵文字は使えません。別のサーバーのカスタム絵文字は、botがそのサーバーにいないと使えません。"
              : "";
      return `リアクションを付けられませんでした(${rx.status})。${why}`;
    }

    await upsertPanel(env, gid, channelId, target.messageId);
    await upsertBinding(env, target.messageId, { key: emoji.key, label: emoji.label, add: addRoles, remove: removeRoles });
    ctx.waitUntil(pokeGateway(env));

    const lines = [`設定しました: ${emoji.label} → ${describe({ add: addRoles, remove: removeRoles })}`];
    const g = [...new Set(addRoles.map((r) => groups.get(r)).filter(Boolean))];
    if (g.length) lines.push(`排他グループ: ${g.join("、")}(同じグループの他のロールは、このリアクションで外れます)`);
    return [...lines, ...warns].join("\n");
  });
}

// 割り当てを1つ削除して、botのリアクションも外す
async function removeOne(i, env, ctx, o) {
  const emoji = parseEmoji(o.emoji);
  const target = parseMessage(i, o.message);
  if (!emoji || !target) return reply("メッセージ(IDかリンク)と絵文字を確認してください。");
  const known = await getPanel(env, target.messageId);
  const b = known?.guild_id === i.guild_id ? await getBinding(env, target.messageId, emoji.key) : null;
  if (!b) return reply("その絵文字の割り当てはありません。/rr list で確認できます。");

  await removeBinding(env, target.messageId, emoji.key);
  const api = parseEmoji(b.label)?.api ?? emoji.api;
  ctx.waitUntil(
    Promise.all([
      dc(env, `/channels/${known.channel_id}/messages/${target.messageId}/reactions/${api}/@me`, { method: "DELETE" }).catch(() => {}),
      pokeGateway(env),
    ])
  );
  return reply(`削除しました: ${b.label}`);
}

// パネルの割り当てをすべて削除して、botのリアクションも外す(ほかの人のリアクションは残る)
async function clearAll(i, env, ctx, o) {
  const target = parseMessage(i, o.message);
  if (!target) return reply("メッセージは、IDか、このサーバーのメッセージリンクで指定してください。");
  const known = await getPanel(env, target.messageId);
  if (!known || known.guild_id !== i.guild_id) return reply("そのメッセージには割り当てがありません。");

  return deferred(i, ctx, async () => {
    const bs = await bindingsOf(env, target.messageId);
    await clearPanel(env, target.messageId);
    for (const b of bs) {
      const api = parseEmoji(b.label)?.api;
      if (api) await dc(env, `/channels/${known.channel_id}/messages/${target.messageId}/reactions/${api}/@me`, { method: "DELETE" }).catch(() => {});
    }
    await pokeGateway(env);
    return `割り当てを${bs.length}件削除しました。`;
  });
}

async function listAll(i, env) {
  const gid = i.guild_id;
  const panels = await panelsOf(env, gid);
  if (!panels.length) return reply("割り当てはまだありません。/rr panel でパネルを作り、/rr add で割り当ててください。");
  const lines = panels.flatMap((p) => [linkOf(gid, p.channelId, p.messageId), ...p.bindings.map((b) => `　${b.label} → ${describe(b)}`)]);
  const text = lines.join("\n");
  return reply(text.length > 1900 ? `${text.slice(0, 1880)}\n…(長いので省略)` : text);
}

async function groupSet(i, env, ctx, o) {
  const name = String(o.name ?? "").trim().toLowerCase();
  const roles = pick(o, "role");
  if (!name) return reply("グループ名を指定してください。");
  return deferred(i, ctx, async () => {
    const { errors, warns } = await roleProblems(env, i.guild_id, roles);
    if (errors.length) return errors.join("\n");
    await setGroup(env, i.guild_id, name, roles);
    return [
      `グループ「${name}」に入れました: ${R(roles)}`,
      "/rr のリアクションで、このグループのロールを付与すると、同じグループの他のロールは外れます(最後に取ったものが残る)。",
      "※ グループ名は小文字にそろえて保存します。他の方法(手動・他のbot)でのロール付与には、排他は効きません。",
      ...warns,
    ].join("\n");
  });
}

async function groupUnset(i, env, ctx, o) {
  const roles = pick(o, "role");
  await unsetGroup(env, i.guild_id, roles);
  return reply(`グループから外しました: ${R(roles)}`);
}

async function groupList(i, env) {
  const groups = await groupsOf(env, i.guild_id);
  if (!groups.size) return reply("グループはまだありません。/rr group set で作れます。");
  const byName = new Map();
  for (const [role, g] of groups) byName.set(g, [...(byName.get(g) ?? []), role]);
  return reply([...byName].map(([g, roles]) => `${g}: ${R(roles)}`).join("\n"));
}

// Anti-Nuke の巻き戻し(ログの「♻️ 巻き戻す」)。事件で記録した操作を、保存した写し(snap)と監査ログの古い値から元に戻す
// 1回の呼び出しで budget の分だけ進め、続きは毎分の cron(index.js の scheduled)。restore_lease で同じ事件を同時に2か所で処理しない
// 操作ごとの結果は nuke_actions.restore_state に入れる: done:<文> / fail:<文> / skip:<文> / wip:<新しいロール>:<次の番号>(ロールの上書きの付け直しの途中)
//
// 順番(phase):
//   1 消されたロールを作り直す(古いID → 新しいID を restore_map.r に覚える)→ 1.5 作り直したロールの位置をまとめて戻す
//   2 消されたカテゴリ → 3 消されたチャンネル(カテゴリ・権限の上書きのロールは新しいIDに置き換える。restore_map.c)
//   4 作り直したロールの、残っているチャンネルの権限の上書きを付け直す
//   5 変えられたロール・チャンネル・権限の上書きを戻す(新しい順に戻すので、最後は一番古い値になる)
//   6 メンバーのロール・ニックネーム・タイムアウトを戻す  7 BAN を解く(解除された BAN はし直す)
//   8 作られたチャンネル・ロール・Webhook を消す、追加された bot をキック  9 サーバー設定を戻す
// 戻せないもの: キック・一括削除された人、消されたメッセージ、消された Webhook、アイコンなどの画像、消されたロールを持っていたメンバー(誰が持っていたか分からない)
import { dc } from "../../lib/discord.js";
import { basePerms } from "../permsim/core.js";
import { A } from "./rules.js";

const RESERVE = 1; // ログの書き換えの分
const CREATABLE = new Set([0, 2, 4, 5, 13, 15, 16]); // 作り直せるチャンネルの種類(スレッドは除く)
const CHANNEL_KEYS = ["name", "type", "topic", "nsfw", "bitrate", "user_limit", "rate_limit_per_user", "position", "rtc_region", "video_quality_mode", "default_auto_archive_duration", "default_sort_order", "default_forum_layout", "default_thread_rate_limit_per_user"];
const CHANNEL_UPDATE_KEYS = ["name", "topic", "nsfw", "bitrate", "user_limit", "rate_limit_per_user", "rtc_region", "video_quality_mode", "default_auto_archive_duration"];
const ROLE_KEYS = ["name", "color", "hoist", "mentionable", "permissions", "unicode_emoji"];
const GUILD_KEYS = ["name", "description", "verification_level", "explicit_content_filter", "default_message_notifications", "afk_channel_id", "afk_timeout", "system_channel_id", "system_channel_flags", "rules_channel_id", "public_updates_channel_id", "preferred_locale"];
const GUILD_LABELS = { icon_hash: "アイコン", banner_hash: "バナー", splash_hash: "招待の背景", discovery_splash_hash: "公開サーバーの背景", vanity_url_code: "バニティURL", mfa_level: "2段階認証の必須化", owner_id: "オーナー" };

const changeOf = (a, key) => (a.changes ?? []).find((c) => c.key === key);
const oldOf = (a, key) => changeOf(a, key)?.old_value;
const clean = (s) => String(s ?? "").replace(/[`*_~|\\<>@#]/g, "").slice(0, 60) || "(名前なし)";
const isCategory = (a) => (a.snap?.type ?? oldOf(a, "type")) === 4;
const STOP = (r) => r.status === 429 || r.status >= 500; // 次の回にやり直す

// 操作 → 順番(null は戻せない種類)
function phaseOf(a, ctx) {
  switch (a.type) {
    case A.ROLE_DELETE:
      return a.restore?.startsWith("wip:") ? 4 : 1;
    case A.CHANNEL_DELETE:
      return isCategory(a) ? 2 : 3;
    case A.ROLE_UPDATE:
    case A.CHANNEL_UPDATE:
    case A.OVERWRITE_CREATE:
    case A.OVERWRITE_UPDATE:
    case A.OVERWRITE_DELETE:
      return 5;
    case A.MEMBER_ROLE_UPDATE:
    case A.MEMBER_UPDATE:
      return 6;
    case A.MEMBER_BAN_ADD:
    case A.MEMBER_BAN_REMOVE:
      return 7;
    case A.CHANNEL_CREATE:
    case A.ROLE_CREATE:
    case A.WEBHOOK_CREATE:
    case A.BOT_ADD:
      return 8;
    case A.GUILD_UPDATE:
      return 9;
    default:
      return null;
  }
}

// 戻せない種類の理由
function unrestorable(a) {
  if (a.type === A.MEMBER_KICK) return "キックされた人は戻せません(招待し直してください)";
  if (a.type === A.MEMBER_PRUNE) return "一括削除された人は戻せません";
  if (a.type === A.WEBHOOK_DELETE) return "消された Webhook は戻せません(URL が変わるため)";
  return "この種類の操作は戻せません";
}

// 事件の操作から、作られた・消された対象と、ロールの一番古い値を集める
function contextOf(actions) {
  const created = new Set(actions.filter((a) => a.type === A.CHANNEL_CREATE || a.type === A.ROLE_CREATE).map((a) => a.target));
  const deletedChannels = new Set(actions.filter((a) => a.type === A.CHANNEL_DELETE).map((a) => a.target));
  const deletedRoles = new Set(actions.filter((a) => a.type === A.ROLE_DELETE).map((a) => a.target));
  // 消す前に変えられていたロールは、変える前の値で作り直す
  const roleOld = new Map();
  for (const a of [...actions].filter((x) => x.type === A.ROLE_UPDATE).sort((x, y) => y.at - x.at)) {
    const o = roleOld.get(a.target) ?? {};
    for (const c of a.changes ?? []) if (ROLE_KEYS.includes(c.key)) o[c.key] = c.old_value;
    roleOld.set(a.target, o);
  }
  return { created, deletedChannels, deletedRoles, roleOld };
}

// 1回分を進める。{ done: 終わったか, stopped: 429 などで止めたか, actions: 最後に読み直した操作の一覧(ログの書き換えに使う) } を返す
// io: { listActions, setActionState, saveMap, quarantined } / budget.left: 使える Discord API の回数
// 操作の一覧は最初と最後の2回だけ読む(途中で変えるのはこの処理だけ。restore_lease で同時に1か所)。最後に読み直すのは、NUKE_MORE で足された操作を拾うため
export async function runRestore(env, inc, budget, io, who = "") {
  const gid = inc.guild_id;
  const map = { r: {}, c: {}, pos: false, ...(inc.restore_map ? JSON.parse(inc.restore_map) : {}) };
  // この理由の文で、ロール保護(features/roleguard/rules.js ALLOWED_SELF)は戻したロール・権限を取り消さない。変えるときは一緒に
  const headers = { "X-Audit-Log-Reason": encodeURIComponent(`Anti-Nuke: 巻き戻し (${who || inc.restore_by || ""})`.slice(0, 400)) };
  const call = async (path, init = {}) => {
    budget.left--;
    return dc(env, path, { ...init, headers: { ...headers, ...init.headers } });
  };

  if (budget.left < 2 + RESERVE + 1) return { done: false };
  const [g, m] = await Promise.all([call(`/guilds/${gid}`), call(`/guilds/${gid}/members/${env.DISCORD_APP_ID}`)]);
  if (!g.ok || !m.ok) return { done: false, stopped: true, error: `サーバー情報を取得できませんでした(${g.ok ? m.status : g.status})` };
  const guild = await g.json();
  const me = await m.json();
  const roleById = new Map(guild.roles.map((r) => [r.id, r]));
  const botTop = Math.max(0, ...me.roles.map((id) => roleById.get(id)?.position ?? 0));
  const botPerms = basePerms(guild.roles, gid, me.roles, guild.owner_id === env.DISCORD_APP_ID);
  const roleId = (id) => map.r[id] ?? id;
  const roleExists = (id) => roleById.has(id) || Object.values(map.r).includes(id);

  const quarantined = await io.quarantined(env, gid);
  const actions = await io.listActions(env, inc.id);
  const ctx = contextOf(actions);
  const setState = async (a, state) => {
    a.restore = state;
    await io.setActionState(env, a.id, state);
  };
  // restore_map は変わったときだけ書く(ロール・チャンネルを作り直したら、二重に作らないようすぐ書く)
  let saved = JSON.stringify(map);
  const saveMap = async () => {
    const now = JSON.stringify(map);
    if (now === saved) return;
    await io.saveMap(env, inc.id, map);
    saved = now;
  };
  // 戻せない種類は先に印を付ける
  for (const a of actions) {
    if (!a.restore && phaseOf(a, ctx) === null) await setState(a, `skip:${unrestorable(a)}`);
  }

  // 作り直したロールの位置(1回で全部)。ロールを作り終えてから、チャンネルの前に
  const placeRoles = async () => {
    const list = actions
      .filter((a) => a.type === A.ROLE_DELETE && map.r[a.target] && Number.isInteger(a.snap?.position))
      .map((a) => ({ id: map.r[a.target], position: Math.max(1, Math.min(a.snap.position, botTop - 1)) }));
    if (list.length) {
      const r = await call(`/guilds/${gid}/roles`, { method: "PATCH", body: JSON.stringify(list) });
      if (STOP(r)) return false;
    }
    map.pos = true;
    return true;
  };

  // ロールを作り直したあと、同じ回のうちに上書きの付け直し(phase 4)まで進めるため、数回まわす
  let stopped = false;
  for (let pass = 0; pass < 3 && !stopped && budget.left > RESERVE; pass++) {
    const pending = actions
      .filter((a) => (!a.restore || a.restore.startsWith("wip:")) && phaseOf(a, ctx) !== null)
      .map((a) => ({ a, phase: phaseOf(a, ctx) }))
      .sort((x, y) => x.phase - y.phase || (x.phase === 5 ? y.a.at - x.a.at : x.a.at - y.a.at) || x.a.id - y.a.id);
    if (!pending.length) break;
    for (const { a, phase } of pending) {
      if (phase > 1 && !map.pos) {
        if (budget.left <= RESERVE) break;
        if (!(await placeRoles())) {
          stopped = true;
          break;
        }
      }
      if (budget.left <= RESERVE) break;
      const res = await restoreOne(a, { gid, guild, map, ctx, call, roleId, roleExists, botTop, botPerms, budget, roleById, quarantined });
      if (res.state) await setState(a, res.state);
      await saveMap();
      if (res.stop) {
        stopped = true;
        break;
      }
    }
  }
  if (!stopped && !map.pos && budget.left > RESERVE) await placeRoles();
  await saveMap();
  const latest = await io.listActions(env, inc.id);
  const left = latest.filter((a) => !a.restore || a.restore.startsWith("wip:"));
  return { done: left.length === 0 && map.pos, stopped, actions: latest };
}

// 操作1件を戻す。{ state, stop } を返す(stop: 429 などで、この回はやめる。state がなければ次の回にやり直す)
async function restoreOne(a, x) {
  const { gid, map, ctx, call, roleId, roleExists } = x;
  const t = a.target;
  const fail = (r, what) => (STOP(r) ? { stop: true } : { state: `fail:${what}(${r.status})` });

  switch (a.type) {
    // ---- 1 / 4: ロール ----
    case A.ROLE_DELETE: {
      if (ctx.created.has(t)) return { state: "skip:この事件で作られたロールなので、作り直しません" };
      let newId = map.r[t];
      if (!a.restore?.startsWith("wip:")) {
        const s = { ...(a.snap ?? {}) };
        for (const k of ROLE_KEYS) if (s[k] === undefined && oldOf(a, k) !== undefined) s[k] = oldOf(a, k);
        Object.assign(s, ctx.roleOld.get(t) ?? {});
        const want = BigInt(s.permissions ?? 0);
        const perms = want & x.botPerms;
        const body = { name: s.name ?? "復元したロール", permissions: String(perms), color: s.color ?? 0, hoist: !!s.hoist, mentionable: !!s.mentionable, ...(s.unicode_emoji ? { unicode_emoji: s.unicode_emoji } : {}) };
        let r = await call(`/guilds/${gid}/roles`, { method: "POST", body: JSON.stringify(body) });
        if (!r.ok && r.status === 400 && body.unicode_emoji) {
          delete body.unicode_emoji; // ロールのアイコンはサーバーのブーストが必要
          r = await call(`/guilds/${gid}/roles`, { method: "POST", body: JSON.stringify(body) });
        }
        if (!r.ok) return fail(r, `@${clean(s.name)} を作り直せませんでした`);
        newId = (await r.json()).id;
        map.r[t] = newId;
        const note = perms !== want ? "(bot が持っていない権限は付けられませんでした)" : "";
        const ows = (s.overwrites ?? []).filter((o) => !ctx.deletedChannels.has(o.channel));
        if (!ows.length) return { state: `done:@${clean(s.name)} を作り直しました${note}` };
        return { state: `wip:${newId}:0:${note}` };
      }
      // 残っているチャンネルの権限の上書きを付け直す(途中で budget が尽きたら、続きから)
      const [, id, from, note = ""] = a.restore.split(":");
      newId = id;
      const ows = (a.snap?.overwrites ?? []).filter((o) => !ctx.deletedChannels.has(o.channel));
      let k = Number(from) || 0;
      for (; k < ows.length; k++) {
        if (x.budget.left <= RESERVE) return { stop: true, state: `wip:${newId}:${k}:${note}` };
        const o = ows[k];
        const r = await call(`/channels/${o.channel}/permissions/${newId}`, { method: "PUT", body: JSON.stringify({ type: 0, allow: o.allow, deny: o.deny }) });
        if (STOP(r)) return { stop: true, state: `wip:${newId}:${k}:${note}` };
      }
      return { state: `done:@${clean(a.snap?.name)} を作り直し、${ows.length}件のチャンネルの権限を付け直しました${note}` };
    }

    // ---- 2 / 3: チャンネル ----
    case A.CHANNEL_DELETE: {
      if (ctx.created.has(t)) return { state: "skip:この事件で作られたチャンネルなので、作り直しません" };
      const s = { ...(a.snap ?? {}) };
      for (const k of [...CHANNEL_KEYS, "permission_overwrites"]) if (s[k] === undefined && oldOf(a, k) !== undefined) s[k] = oldOf(a, k);
      if (!CREATABLE.has(s.type)) return { state: `skip:#${clean(s.name)} はスレッドなどのため作り直せません` };
      const body = {};
      for (const k of CHANNEL_KEYS) if (s[k] !== undefined && s[k] !== null) body[k] = s[k];
      body.name = s.name ?? "復元したチャンネル";
      if (s.parent_id) {
        const p = map.c[s.parent_id] ?? s.parent_id;
        if (!ctx.deletedChannels.has(s.parent_id) || map.c[s.parent_id]) body.parent_id = p;
      }
      body.permission_overwrites = (s.permission_overwrites ?? [])
        .map((o) => ({ id: Number(o.type) === 0 ? roleId(o.id) : o.id, type: Number(o.type), allow: String(o.allow ?? 0), deny: String(o.deny ?? 0) }))
        .filter((o) => o.type === 1 || o.id === gid || roleExists(o.id));
      if (s.type === 15 || s.type === 16) body.available_tags = (s.available_tags ?? []).map(({ name, moderated, emoji_id, emoji_name }) => ({ name, moderated, emoji_id, emoji_name }));
      let r = await call(`/guilds/${gid}/channels`, { method: "POST", body: JSON.stringify(body) });
      let note = "";
      if (!r.ok && r.status === 400) {
        // サーバーのブーストで使える値(ビットレートなど)が変わったときなどは、最小限の設定で作る
        const min = { name: body.name, type: body.type, parent_id: body.parent_id, permission_overwrites: body.permission_overwrites, position: body.position, topic: body.topic };
        r = await call(`/guilds/${gid}/channels`, { method: "POST", body: JSON.stringify(min) });
        note = "(一部の設定は戻せませんでした)";
      }
      if (!r.ok) return fail(r, `#${clean(s.name)} を作り直せませんでした`);
      map.c[t] = (await r.json()).id;
      return { state: `done:${s.type === 4 ? `カテゴリ「${clean(s.name)}」` : `#${clean(s.name)}`} を作り直しました${note}${s.type === 4 ? "" : "(メッセージは戻せません)"}` };
    }

    // ---- 5: 変更を戻す ----
    case A.ROLE_UPDATE: {
      if (ctx.deletedRoles.has(t)) return { state: "skip:このあと消されたロールなので、作り直すときに戻します" };
      if (ctx.created.has(t)) return { state: "skip:この事件で作られたロールなので、消します" };
      const body = {};
      for (const c of a.changes ?? []) if (ROLE_KEYS.includes(c.key) && c.old_value !== undefined) body[c.key] = c.old_value;
      if (!Object.keys(body).length) return { state: "skip:戻せる変更がありません(位置・アイコンなど)" };
      const r = await call(`/guilds/${gid}/roles/${t}`, { method: "PATCH", body: JSON.stringify(body) });
      if (r.status === 404) return { state: "skip:ロールが見つかりません" };
      return r.ok ? { state: `done:<@&${t}> の変更を戻しました` } : fail(r, `<@&${t}> の変更を戻せませんでした`);
    }
    case A.CHANNEL_UPDATE: {
      if (ctx.deletedChannels.has(t) || ctx.created.has(t)) return { state: "skip:このあと消された・この事件で作られたチャンネルです" };
      const body = {};
      for (const c of a.changes ?? []) if (CHANNEL_UPDATE_KEYS.includes(c.key) && c.old_value !== undefined) body[c.key] = c.old_value;
      if (!Object.keys(body).length) return { state: "skip:戻せる変更がありません" };
      const r = await call(`/channels/${t}`, { method: "PATCH", body: JSON.stringify(body) });
      if (r.status === 404) return { state: "skip:チャンネルが見つかりません" };
      return r.ok ? { state: `done:<#${t}> の変更を戻しました` } : fail(r, `<#${t}> の変更を戻せませんでした`);
    }
    case A.OVERWRITE_CREATE:
    case A.OVERWRITE_UPDATE:
    case A.OVERWRITE_DELETE: {
      if (ctx.deletedChannels.has(t) || ctx.created.has(t)) return { state: "skip:このあと消された・この事件で作られたチャンネルです" };
      const oid = a.options?.id;
      const type = Number(a.options?.type ?? 0);
      if (!oid) return { state: "skip:対象が分かりません" };
      if (a.type === A.OVERWRITE_CREATE) {
        const r = await call(`/channels/${t}/permissions/${oid}`, { method: "DELETE" });
        return r.ok || r.status === 404 ? { state: `done:<#${t}> に足された権限の上書きを消しました` } : fail(r, `<#${t}> の権限の上書きを消せませんでした`);
      }
      let allow = oldOf(a, "allow");
      let deny = oldOf(a, "deny");
      if (allow === undefined || deny === undefined) {
        // 片方だけ変わったときは、いまの値を読んでから戻す
        const cr = await call(`/channels/${t}`);
        if (!cr.ok) return cr.status === 404 ? { state: "skip:チャンネルが見つかりません" } : fail(cr, `<#${t}> を読めませんでした`);
        const cur = ((await cr.json()).permission_overwrites ?? []).find((o) => o.id === oid) ?? { allow: "0", deny: "0" };
        allow ??= cur.allow;
        deny ??= cur.deny;
      }
      const id = type === 0 ? roleId(oid) : oid;
      const r = await call(`/channels/${t}/permissions/${id}`, { method: "PUT", body: JSON.stringify({ type, allow: String(allow), deny: String(deny) }) });
      if (r.status === 404) return { state: "skip:チャンネルが見つかりません" };
      return r.ok ? { state: `done:<#${t}> の権限の上書きを戻しました` } : fail(r, `<#${t}> の権限の上書きを戻せませんでした`);
    }

    // ---- 6: メンバー ----
    case A.MEMBER_ROLE_UPDATE: {
      // いまのロールを読んで、まとめて1回で書き換える(ロールの数に関係なく Discord API は2回)
      const add = (changeOf(a, "$add")?.new_value ?? []).map((r) => r.id);
      const rem = x.quarantined?.has(t) ? [] : (changeOf(a, "$remove")?.new_value ?? []).map((r) => roleId(r.id)).filter(roleExists);
      if (!add.length && !rem.length) return { state: "skip:戻せる変更がありません" };
      if (x.budget.left <= RESERVE + 2) return { stop: true };
      const mr = await call(`/guilds/${gid}/members/${t}`);
      if (mr.status === 404) return { state: "skip:サーバーにいません" };
      if (!mr.ok) return fail(mr, `<@${t}> を読めませんでした`);
      const cur = (await mr.json()).roles ?? [];
      // bot が付け外しできるロール(作り直したロール、または bot より下の管理ロール以外)
      const made = new Set(Object.values(map.r));
      const can = (id) => made.has(id) || (x.roleById.has(id) && !x.roleById.get(id).managed && x.roleById.get(id).position < x.botTop);
      const drop = add.filter((id) => cur.includes(id));
      const back = rem.filter((id) => !cur.includes(id));
      const cannot = [...drop, ...back].filter((id) => !can(id)).length;
      const dropOk = drop.filter(can);
      const backOk = back.filter(can);
      if (dropOk.length || backOk.length) {
        const r = await call(`/guilds/${gid}/members/${t}`, { method: "PATCH", body: JSON.stringify({ roles: [...cur.filter((id) => !dropOk.includes(id)), ...backOk] }) });
        if (r.status === 404) return { state: "skip:サーバーにいません" };
        if (!r.ok) return fail(r, `<@${t}> のロールを戻せませんでした`);
      }
      const text = `<@${t}> のロールを戻しました(外す ${dropOk.length} / 付け直す ${backOk.length})`;
      return cannot ? { state: `fail:${text}。${cannot}件は bot より上・bot のロールのため戻せません` } : { state: `done:${text}` };
    }
    case A.MEMBER_UPDATE: {
      const body = {};
      const nick = changeOf(a, "nick");
      if (nick) body.nick = nick.old_value ?? null;
      const to = changeOf(a, "communication_disabled_until");
      if (to && !x.quarantined?.has(t)) body.communication_disabled_until = to.old_value && Date.parse(to.old_value) > Date.now() ? to.old_value : null;
      for (const k of ["mute", "deaf"]) if (changeOf(a, k)) body[k] = !!oldOf(a, k);
      if (!Object.keys(body).length) return { state: "skip:戻せる変更がありません" };
      const r = await call(`/guilds/${gid}/members/${t}`, { method: "PATCH", body: JSON.stringify(body) });
      if (r.status === 404) return { state: "skip:サーバーにいません" };
      return r.ok ? { state: `done:<@${t}> の変更を戻しました` } : fail(r, `<@${t}> の変更を戻せませんでした`);
    }

    // ---- 7: BAN ----
    case A.MEMBER_BAN_ADD: {
      const r = await call(`/guilds/${gid}/bans/${t}`, { method: "DELETE" });
      if (r.status === 404) return { state: `skip:<@${t}> の BAN はすでに解除されています` };
      return r.ok ? { state: `done:<@${t}> の BAN を解きました(招待し直してください)` } : fail(r, `<@${t}> の BAN を解けませんでした`);
    }
    case A.MEMBER_BAN_REMOVE: {
      const r = await call(`/guilds/${gid}/bans/${t}`, { method: "PUT", body: JSON.stringify({}) });
      return r.ok ? { state: `done:<@${t}> を BAN し直しました` } : fail(r, `<@${t}> を BAN し直せませんでした`);
    }

    // ---- 8: 作られたものを消す ----
    case A.CHANNEL_CREATE: {
      const r = await call(`/channels/${t}`, { method: "DELETE" });
      if (r.status === 404) return { state: "skip:すでに消えています" };
      return r.ok ? { state: `done:作られたチャンネル #${clean(oldOf(a, "name") ?? changeOf(a, "name")?.new_value)} を消しました` } : fail(r, `<#${t}> を消せませんでした`);
    }
    case A.ROLE_CREATE: {
      const r = await call(`/guilds/${gid}/roles/${t}`, { method: "DELETE" });
      if (r.status === 404) return { state: "skip:すでに消えています" };
      return r.ok ? { state: `done:作られたロール @${clean(changeOf(a, "name")?.new_value)} を消しました` } : fail(r, `<@&${t}> を消せませんでした`);
    }
    case A.WEBHOOK_CREATE: {
      const r = await call(`/webhooks/${t}`, { method: "DELETE" });
      if (r.status === 404) return { state: "skip:すでに消えています" };
      return r.ok ? { state: `done:作られた Webhook ${clean(changeOf(a, "name")?.new_value)} を消しました` } : fail(r, "Webhook を消せませんでした");
    }
    case A.BOT_ADD: {
      const r = await call(`/guilds/${gid}/members/${t}`, { method: "DELETE" });
      if (r.status === 404) return { state: "skip:すでにいません" };
      return r.ok ? { state: `done:追加された bot <@${t}> をキックしました` } : fail(r, `bot <@${t}> をキックできませんでした`);
    }

    // ---- 9: サーバー設定 ----
    case A.GUILD_UPDATE: {
      const body = {};
      const cannot = [];
      for (const c of a.changes ?? []) {
        if (GUILD_KEYS.includes(c.key)) body[c.key] = c.key.endsWith("channel_id") && c.old_value ? (map.c[c.old_value] ?? c.old_value) : (c.old_value ?? null);
        else cannot.push(GUILD_LABELS[c.key] ?? c.key);
      }
      const note = cannot.length ? `(${cannot.join("・")} は戻せません)` : "";
      if (!Object.keys(body).length) return { state: `skip:戻せる変更がありません${note}` };
      const r = await call(`/guilds/${gid}`, { method: "PATCH", body: JSON.stringify(body) });
      return r.ok ? { state: `done:サーバー設定を戻しました${note}` } : fail(r, "サーバー設定を戻せませんでした");
    }
  }
  return { state: `skip:${unrestorable(a)}` };
}

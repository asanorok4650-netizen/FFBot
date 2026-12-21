// Anti-Nuke の隔離と解除
// 隔離: 外せるロール(bot より下・bot の管理ロール以外)をすべて外して隔離ロールを付ける → 人ならタイムアウト / bot ならその bot のロールの権限を0にする
//       外したロールと bot のロールの元の権限は D1(nuke_quarantine)に覚えておき、解除で戻す
//       bot より上のロールを持つ人は隔離しきれない(外せるロールだけ外す)。オーナーは隔離できない
// 隔離中の人の一覧は /internal/targets で Gateway に渡し、隔離を勝手に解く操作を見張る
// 変えたら呼び出し側(core.js)が、ログを出したあとで1回だけ pokeGateway する(Render を往復するので、隔離のたびには呼ばない)
// Discord API は、隔離1人で多くて3回(ロール / タイムアウト / bot のロールの権限)、解除で多くて2回
import { dc } from "../../lib/discord.js";
import { applyAppealRole } from "../warn/appeal.js";
import { saveAn, timeoutLabel } from "./config.js";
import { A, UNQ } from "./rules.js";
import { saveQuarantine, getQuarantine, deleteQuarantine } from "./store.js";

const audit = (text) => ({ "X-Audit-Log-Reason": encodeURIComponent(text.slice(0, 400)) });
const R = (ids) => ids.map((id) => `<@&${id}>`).join(" ");

// ロールの位置と、bot のロールの一番上
export function rankOf(guild, me) {
  const roles = new Map((guild?.roles ?? []).map((r) => [r.id, r]));
  const botTop = Math.max(0, ...(me?.roles ?? []).map((id) => roles.get(id)?.position ?? 0));
  return { roles, botTop, below: (id) => (roles.get(id)?.position ?? Infinity) < botTop };
}

// 隔離する。{ state: done|partial|owner|gone|error, text } を返す
// guild: GET /guilds/{id} / member: 対象のメンバー(いなければ null) / me: bot のメンバー
export async function quarantine(env, { gid, uid, guild, member, me, cfg, incidentId, reason }) {
  if (!guild || !me) return { state: "error", text: "⚠️ サーバー情報を取得できなかったため、隔離していません。" };
  if (uid === guild.owner_id) return { state: "owner", text: "オーナーは隔離できません(Discord の仕様)。" };
  if (!member) return { state: "gone", text: "サーバーにいないため、隔離していません。" };
  const { roles, below } = rankOf(guild, me);
  const headers = audit(`Anti-Nuke: 隔離 (${reason})`);
  const problems = [];

  const removable = member.roles.filter((id) => roles.has(id) && !roles.get(id).managed && below(id) && id !== cfg.qRoleId);
  const above = member.roles.filter((id) => roles.has(id) && !below(id)).sort((a, b) => roles.get(b).position - roles.get(a).position);
  const qr = cfg.qRoleId && roles.has(cfg.qRoleId) && below(cfg.qRoleId) ? cfg.qRoleId : null;
  const next = [...member.roles.filter((id) => !removable.includes(id)), ...(qr && !member.roles.includes(qr) ? [qr] : [])];
  let removed = [];
  if (next.length !== member.roles.length || removable.length) {
    const r = await dc(env, `/guilds/${gid}/members/${uid}`, { method: "PATCH", headers, body: JSON.stringify({ roles: next }) });
    if (r.ok) removed = removable;
    else problems.push(`ロールを外せませんでした(${r.status})`);
  }
  if (cfg.qRoleId && !qr) problems.push(roles.has(cfg.qRoleId) ? `隔離ロール <@&${cfg.qRoleId}> が bot より上にあります` : "隔離ロールが見つかりません");

  // bot: その bot のロール(管理ロール)は外せないので、権限を0にする
  let botRole = null;
  let timedOut = false;
  if (member.user?.bot) {
    const mr = guild.roles.find((r) => r.tags?.bot_id === uid);
    if (mr && below(mr.id) && mr.permissions !== "0") {
      const r = await dc(env, `/guilds/${gid}/roles/${mr.id}`, { method: "PATCH", headers, body: JSON.stringify({ permissions: "0" }) });
      if (r.ok) botRole = { id: mr.id, permissions: mr.permissions };
      else problems.push(`bot のロールの権限を0にできませんでした(${r.status})`);
    } else if (mr && !below(mr.id)) problems.push(`bot のロール <@&${mr.id}> が FFBot より上にあります`);
  } else if (cfg.timeoutSec > 0) {
    // タイムアウトはロールを外したあとにする(管理者のロールを持ったままだとタイムアウトできないため)
    const until = new Date(Date.now() + cfg.timeoutSec * 1000).toISOString();
    const r = await dc(env, `/guilds/${gid}/members/${uid}`, { method: "PATCH", headers, body: JSON.stringify({ communication_disabled_until: until }) });
    if (r.ok) timedOut = true;
    else problems.push(`タイムアウトできませんでした(${r.status})`);
  }

  await saveQuarantine(env, { guildId: gid, userId: uid, incidentId, roles: removed, botRole });

  const did = [
    removed.length ? `ロール ${removed.length}個を外す` : "",
    qr ? `${R([qr])} を付ける` : "",
    timedOut ? `タイムアウト ${timeoutLabel(cfg.timeoutSec)}` : "",
    botRole ? `bot のロール ${R([botRole.id])} の権限を0にする` : "",
  ].filter(Boolean);
  if (above.length) {
    return {
      state: "partial",
      above: above.slice(0, 5),
      text: [`⚠️ 隔離できませんでした(bot より上のロール ${R(above.slice(0, 5))} を持っています)。`, did.length ? `できたこと: ${did.join("・")}` : "", ...problems].filter(Boolean).join("\n"),
    };
  }
  return { state: problems.length ? "partial" : "done", text: [`🔒 隔離しました${did.length ? `(${did.join("・")})` : ""}。`, ...problems.map((p) => `⚠️ ${p}`)].join("\n") };
}

// 隔離を解く。結果の文を返す
export async function release(env, { gid, uid, guild, member, me, cfg, who }) {
  const row = await getQuarantine(env, gid, uid);
  if (!row) return "隔離中ではありません(すでに解かれています)。";
  if (!guild || !me) return "⚠️ サーバー情報を取得できませんでした。もう一度押してください。";
  const { roles, below } = rankOf(guild, me);
  // この理由の文で、ロール保護(features/roleguard/rules.js ALLOWED_SELF)は戻したロールを外さない。変えるときは一緒に
  const headers = audit(`Anti-Nuke: 隔離の解除 (${who})`);
  const out = [];
  if (member) {
    const back = row.roles.filter((id) => roles.has(id) && !roles.get(id).managed && below(id));
    const next = [...new Set([...member.roles.filter((id) => id !== cfg.qRoleId), ...back])];
    const r = await dc(env, `/guilds/${gid}/members/${uid}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ roles: next, ...(member.user?.bot ? {} : { communication_disabled_until: null }) }),
    });
    if (!r.ok) return `⚠️ ロールを戻せませんでした(${r.status})。bot のロールの位置と「ロールの管理」「メンバーをタイムアウト」権限を確認して、もう一度押してください。`;
    out.push(`🔓 隔離を解きました(ロール ${back.length}個を戻しました${row.roles.length > back.length ? `。${row.roles.length - back.length}個は消されたか bot より上にあるため戻せません` : ""})。`);
  } else out.push("🔓 隔離を解きました(サーバーにいないため、ロールは戻していません)。");
  if (row.bot_role && roles.has(row.bot_role.id)) {
    const r = await dc(env, `/guilds/${gid}/roles/${row.bot_role.id}`, { method: "PATCH", headers, body: JSON.stringify({ permissions: row.bot_role.permissions }) });
    out.push(r.ok ? `bot のロール <@&${row.bot_role.id}> の権限を戻しました。` : `⚠️ bot のロール <@&${row.bot_role.id}> の権限を戻せませんでした(${r.status})。`);
  }
  await deleteQuarantine(env, gid, uid);
  return out.join("\n");
}

// 隔離を勝手に解く操作への対処(隔離し直す・隔離ロールの権限を0に戻す)。結果の文の配列を返す
// fetchMember(uid) → メンバーか null
export async function fixUnquarantine(env, { gid, actions, guild, me, cfg, incidentId, fetchMember }) {
  const out = [];
  const done = new Set();
  for (const a of actions ?? []) {
    if (!a.kinds?.includes(UNQ) || done.has(`${a.type}:${a.target}`)) continue;
    done.add(`${a.type}:${a.target}`);
    if ((a.type === A.MEMBER_ROLE_UPDATE || a.type === A.MEMBER_UPDATE) && (await getQuarantine(env, gid, a.target))) {
      const q = await quarantine(env, { gid, uid: a.target, guild, member: await fetchMember(a.target), me, cfg, incidentId, reason: "隔離が解かれたため隔離し直し" });
      out.push(`<@${a.target}> を隔離し直しました: ${q.text.split("\n")[0]}`);
    } else if (a.target === cfg.qRoleId && a.type === A.ROLE_UPDATE) {
      const r = await dc(env, `/guilds/${gid}/roles/${a.target}`, { method: "PATCH", headers: audit("Anti-Nuke: 隔離ロールの権限を戻す"), body: JSON.stringify({ permissions: "0" }) });
      out.push(r.ok ? `隔離ロール <@&${a.target}> の権限を0に戻しました。` : `⚠️ 隔離ロールの権限を戻せませんでした(${r.status})。`);
    } else if (a.target === cfg.qRoleId && a.type === A.ROLE_DELETE) {
      cfg.qRoleId = null;
      await saveAn(env, gid, cfg);
      out.push("⚠️ 隔離ロールが消されました。Anti-Nuke のパネルで作り直してください。");
    } else if (a.type === A.ROLE_UPDATE) {
      out.push(`⚠️ FFBot のロール <@&${a.target}> の権限が減らされました。サーバー設定で戻してください。`);
    }
  }
  return out;
}

// 隔離ロールを作る(権限なし)。ロールのID か { error }
export async function createQuarantineRole(env, gid, who) {
  const r = await dc(env, `/guilds/${gid}/roles`, {
    method: "POST",
    headers: audit(`/secure panel(Anti-Nuke): 隔離ロールを作成 (${who})`),
    body: JSON.stringify({ name: "隔離中", permissions: "0", color: 0x992d22, mentionable: false, hoist: false }),
  });
  if (!r.ok) return { error: r.status };
  return (await r.json()).id;
}

// 全チャンネルで隔離ロールの発言などを拒否する(申し立て中ロールと同じ制限。見ることはできる)
export const applyQuarantineRole = (env, gid, rid, who) => applyAppealRole(env, gid, rid, who, 40, `/secure panel(Anti-Nuke): 隔離ロールの制限 (${who})`);

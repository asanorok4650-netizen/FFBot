// ロール保護 の取り消し(Gateway から届く ROLE_GUARD)
//   grant … オーナー以外が人に保護するロールを付けた → そのロールを外す
//   perm  … オーナー以外がロールに管理者権限を足した → 管理者権限だけを外す(ほかの権限の変更はそのまま)
// Gateway の判定(rules.js)を信じきらず、サーバー情報を取り直して、オーナーか・いまも保護するロールかを確かめ直す
// Discord API: サーバー情報1回 + 外すロールの数(perm は1回)+ セキュリティログ1回 + オーナーへの DM 2回(1分に1回まで)
// 外したこと自体も監査ログ(ロールの付与・削除)に出るが、FFBot の「外す」操作は rules.js の対象外なので、取り消し合いにはならない
import { dc, send } from "../../lib/discord.js";
import { secureLog } from "../secure/store.js";
import { loadRg, dmAllowed } from "./config.js";
import { isGuarded, hasAdmin, ADMIN } from "./rules.js";

const COLOR = 0xf1c40f;
const audit = (text) => ({ "X-Audit-Log-Reason": encodeURIComponent(text.slice(0, 400)) });
const clean = (s) => String(s ?? "").replace(/[*_`~|\\]/g, "\\$&");

// 失敗の理由(Discord API の状態コード → 文)
const why = (status) =>
  status === 403
    ? "botの「ロールの管理」権限がないか、対象のロールが bot のロールと同じか上にあります"
    : status === 404
      ? "メンバーかロールが見つかりません(抜けた・消された)"
      : `Discord API ${status}`;

async function dmOwner(env, owner, guildName, embed) {
  const ch = await dc(env, "/users/@me/channels", { method: "POST", body: JSON.stringify({ recipient_id: owner }) });
  if (!ch.ok) return false;
  const { id } = await ch.json();
  const r = await send(env, id, { content: `**${clean(guildName)}** でロール保護が働きました。`, embeds: [embed], allowed_mentions: { parse: [] } });
  return r.ok;
}

// event: { type: "ROLE_GUARD", guild_id, executor, reason, kind: "grant", target, roles } / { …, kind: "perm", role, old, new }
export async function handleRoleGuard(event, env) {
  const gid = event.guild_id;
  if (!gid || !event.executor) return;
  const cfg = await loadRg(env, gid);
  if (!cfg.enabled) return;
  const g = { r: cfg.roles, a: cfg.admin };

  const gr = await dc(env, `/guilds/${gid}`);
  if (!gr.ok) {
    await secureLog(env, gid, { title: "⚠️ ロール保護: 確認できませんでした", description: `<@${event.executor}> の操作を取り消せませんでした(サーバー情報を取得できません ${gr.status})。手動で確認してください。`, color: 0xed4245 });
    return;
  }
  const guild = await gr.json();
  if (event.executor === guild.owner_id) return;
  const roles = new Map(guild.roles.map((r) => [r.id, r]));
  const infoOf = (id) => (roles.has(id) ? { perms: roles.get(id).permissions, managed: roles.get(id).managed } : null);
  const self = event.executor === env.DISCORD_APP_ID;
  const by = self
    ? `FFBot(/rr・認証などの FFBot の機能による付与。理由: ${clean(event.reason ?? "なし").slice(0, 200)})\n→ その機能の設定から、保護するロールを外してください`
    : `<@${event.executor}>`;
  const lines = [];
  let ok = true;
  let embed;

  if (event.kind === "grant" && event.target) {
    const targets = (event.roles ?? []).filter((id) => roles.has(id) && isGuarded(g, id, infoOf(id)));
    if (!targets.length) return;
    const headers = audit(`/secure panel(ロール保護): オーナー以外による付与を取り消し (${event.executor})`);
    for (const rid of targets) {
      const r = await dc(env, `/guilds/${gid}/members/${event.target}/roles/${rid}`, { method: "DELETE", headers });
      if (r.ok) lines.push(`✅ <@&${rid}> を外しました`);
      else {
        ok = false;
        lines.push(`❌ <@&${rid}> を外せませんでした(${why(r.status)})`);
      }
    }
    embed = {
      title: ok ? "👑 ロール保護: オーナー以外による付与を取り消しました" : "⚠️ ロール保護: 付与を取り消せませんでした",
      color: ok ? COLOR : 0xed4245,
      fields: [
        { name: "付けた人", value: by.slice(0, 1024) },
        { name: "付けられた人", value: `<@${event.target}>` },
        { name: "結果", value: lines.join("\n").slice(0, 1024) },
      ],
    };
  } else if (event.kind === "perm" && event.role) {
    const role = roles.get(event.role);
    // すでに外された・消されたなら何もしない
    if (!role || !hasAdmin(role.permissions)) return;
    const r = await dc(env, `/guilds/${gid}/roles/${event.role}`, {
      method: "PATCH",
      headers: audit(`/secure panel(ロール保護): オーナー以外が足した管理者権限を外す (${event.executor})`),
      body: JSON.stringify({ permissions: String(BigInt(role.permissions) & ~ADMIN) }),
    });
    ok = r.ok;
    const name = event.role === gid ? "@everyone" : `<@&${event.role}>`;
    embed = {
      title: ok ? "👑 ロール保護: オーナー以外が足した管理者権限を外しました" : "⚠️ ロール保護: 管理者権限を外せませんでした",
      color: ok ? COLOR : 0xed4245,
      fields: [
        { name: "変えた人", value: by.replace("付与", "変更").slice(0, 1024) },
        { name: "ロール", value: name },
        { name: "結果", value: ok ? `✅ ${name} から管理者権限を外しました(ほかの権限はそのまま)` : `❌ 外せませんでした(${why(r.status)})` },
      ],
    };
  } else return;

  embed.footer = { text: "保護するロールを付けられるのは、サーバーのオーナーだけです(/secure panel のロール保護)" };
  await secureLog(env, gid, embed);
  // 取り消せなかったときは、DM の設定に関係なく知らせる
  if ((cfg.ownerDm || !ok) && guild.owner_id && (await dmAllowed(env, gid))) {
    await dmOwner(env, guild.owner_id, guild.name, embed).catch((e) => console.warn(`roleguard: オーナーへの DM: ${e.message}`));
  }
}

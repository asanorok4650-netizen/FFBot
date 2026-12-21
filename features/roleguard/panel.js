// ロール保護 の編集パネル。/secure panel(features/secure)の一覧のメニューから開く
// 管理者から守るための機能なので、このパネルを操作できるのは **オーナーだけ**(ほかの管理者は状態を見るだけ。保護を外して付ける、ができないように)
//   1. 保護するロール(最大25)
//   2. [オン/オフ] [👑 管理者権限のロールも保護] [📨 オーナーへの DM] [← 一覧に戻る]
// Discord API はパネルを開くたび・操作のたびに2回(サーバー情報 = オーナーとロール / bot のメンバー情報)
import { json, reply } from "../../lib/interactions.js";
import { dc } from "../../lib/discord.js";
import { noteEmbed } from "../../lib/ui.js";
import { direct } from "../../lib/memo.js";
import { pokeGateway } from "../../lib/gateway.js";
import { loadRg, saveRg, guarding, MAX_ROLES } from "./config.js";
import { hasAdmin } from "./rules.js";

const NO_PERM = "ロール保護の設定は、サーバーのオーナーだけが変更できます(管理者が保護を外してからロールを付ける、ができないようにするため)。";
const NOTE =
  "オーナー以外(管理者・ほかの bot・FFBot の /rr や認証などの機能)が保護するロールを付けると、すぐに外してセキュリティログに記録します。Gateway(Render)が監査ログを受け取っている間だけ働きます。bot に「**監査ログを表示**」「**ロールの管理**」権限と、保護するロールより上にある bot のロールが必要です。";
const COLOR = 0xf1c40f;
const MAX_SHOWN = 15;

const button = (custom_id, text, style = 2) => ({ type: 2, style, custom_id, label: text });
const R = (ids) => ids.map((id) => `<@&${id}>`).join(" ");

// サーバー情報(オーナー・ロール)と bot のロールの一番上の位置
async function loadGuild(env, gid) {
  const [g, me] = await Promise.all([dc(env, `/guilds/${gid}`), dc(env, `/guilds/${gid}/members/${env.DISCORD_APP_ID}`)]);
  if (!g.ok) return { error: g.status };
  const guild = await g.json();
  const member = me.ok ? await me.json() : { roles: [] };
  const pos = new Map(guild.roles.map((r) => [r.id, r.position]));
  const top = Math.max(0, ...member.roles.map((id) => pos.get(id) ?? 0));
  return { guild, top };
}

// /secure panel の一覧に出す1行
export async function roleguardSummary(env, gid, once = direct) {
  const cfg = await once(loadRg, env, gid);
  if (!cfg.enabled) return { ready: false, text: "⬜ オフ" };
  if (!guarding(cfg)) return { ready: false, text: "⚠️ オン — 保護するロールがありません" };
  return { ready: true, text: `✅ オン — 保護するロール ${cfg.roles.length}個${cfg.admin ? " + 管理者権限のロール" : ""} / オーナーだけが付けられます` };
}

// cfg / g: 読み込み済みなら渡す(保存した直後に KV を読み直さない)
export async function roleguardPanel(env, gid, note = "", { user, g, cfg: c } = {}) {
  const [cfg, gl] = await Promise.all([c ?? loadRg(env, gid), g ?? loadGuild(env, gid)]);
  if (gl.error) return { content: `⚠️ サーバー情報を取得できませんでした(${gl.error})。`, embeds: [], components: [{ type: 1, components: [button("sc:home", "← 一覧に戻る")] }] };
  const owner = gl.guild.owner_id;
  const title = `👑 ロール保護 ${cfg.enabled && guarding(cfg) ? "✅" : "⬜"}`;

  if (user !== owner) {
    return {
      content: "",
      embeds: [
        {
          title,
          description: [`**状態:** ${cfg.enabled ? "オン" : "オフ"}`, cfg.enabled && cfg.roles.length ? `**保護するロール:** ${R(cfg.roles)}` : "", cfg.enabled && cfg.admin ? "**管理者権限のロール:** 保護する" : "", "", NO_PERM].filter((x) => x !== "").join("\n"),
          color: COLOR,
        },
        ...noteEmbed(note),
      ],
      components: [{ type: 1, components: [button("sc:home", "← 一覧に戻る")] }],
      allowed_mentions: { parse: [] },
    };
  }

  const roles = new Map(gl.guild.roles.map((r) => [r.id, r]));
  // 管理者権限を持つロール(bot・連携サービスの管理ロールは外せないので除く)
  const adminRoles = gl.guild.roles.filter((r) => r.id !== gid && !r.managed && hasAdmin(r.permissions)).sort((a, b) => b.position - a.position);
  const everyoneAdmin = hasAdmin(roles.get(gid)?.permissions);
  const watched = [...new Set([...cfg.roles, ...(cfg.admin ? adminRoles.map((r) => r.id) : [])])];
  const above = watched.filter((id) => roles.has(id) && roles.get(id).position >= gl.top);
  const gone = cfg.roles.filter((id) => !roles.has(id));

  const lines = [
    `**状態:** ${cfg.enabled ? "オン" : "オフ"}`,
    `**保護するロール:** ${cfg.roles.length ? R(cfg.roles) : "なし(下のメニューで選ぶ)"}`,
    `**管理者権限のロール:** ${
      cfg.admin
        ? `選ばなくても保護する(いま ${adminRoles.length}個${adminRoles.length ? `: ${R(adminRoles.slice(0, MAX_SHOWN).map((r) => r.id))}${adminRoles.length > MAX_SHOWN ? ` ほか${adminRoles.length - MAX_SHOWN}個` : ""}` : ""})。オーナー以外がロールに管理者権限を足したときも、管理者権限を外す`
        : "選んだロールだけ保護する"
    }`,
    `**オーナーへの DM:** ${cfg.ownerDm ? "取り消すたびに送る(1分に1回まで)" : "取り消せなかったときだけ送る"} / **ログ:** セキュリティログ`,
  ];
  if (cfg.enabled && !guarding(cfg)) lines.push("", "⚠️ 保護するロールがありません。ロールを選ぶか、「管理者権限のロールも保護」をオンにしてください。");
  if (above.length) lines.push("", `⚠️ ${R(above.slice(0, MAX_SHOWN))} は bot のロールと同じか上にあるため、付けられても外せません。サーバー設定 → ロール で、bot のロールをこれより上に移動してください。`);
  if (gone.length) lines.push("", `⚠️ 見つからないロールがあります(消された可能性)。メニューで選び直してください。`);
  if (everyoneAdmin) lines.push("", "⚠️ @everyone に管理者権限があります(全員が管理者です)。サーバー設定で外してください。");
  lines.push("", `※ ${NOTE}`, "※ オーナーが付けたとき、Anti-Nuke の「隔離を解く」「巻き戻し」で戻したときは外しません。");

  return {
    content: "",
    embeds: [{ title, description: lines.join("\n").slice(0, 4000), color: COLOR }, ...noteEmbed(note)],
    components: [
      {
        type: 1,
        components: [
          {
            type: 6,
            custom_id: "rg_p:roles",
            placeholder: "👑 保護するロール(オーナーだけが付けられる)",
            min_values: 0,
            max_values: MAX_ROLES,
            ...(cfg.roles.length ? { default_values: cfg.roles.filter((id) => roles.has(id)).map((id) => ({ id, type: "role" })) } : {}),
          },
        ],
      },
      {
        type: 1,
        components: [
          button("rg_p:on", cfg.enabled ? "✅ オン(押すとオフ)" : "⬜ オフ(押すとオン)", cfg.enabled ? 3 : 2),
          button("rg_p:admin", `👑 管理者権限のロールも保護: ${cfg.admin ? "オン" : "オフ"}`, cfg.admin ? 1 : 2),
          button("rg_p:dm", `📨 オーナーへの DM: ${cfg.ownerDm ? "毎回" : "失敗時だけ"}`, cfg.ownerDm ? 1 : 2),
          button("sc:home", "← 一覧に戻る"),
        ],
      },
    ],
    allowed_mentions: { parse: [] },
  };
}

export async function handlePanel(i, env, ctx) {
  const gid = i.guild_id;
  const uid = i.member?.user?.id;
  const id = i.data.custom_id ?? "";
  const [cfg, g] = await Promise.all([loadRg(env, gid), loadGuild(env, gid)]);
  if (g.error) return reply(`⚠️ サーバー情報を取得できませんでした(${g.error})。`);
  if (!uid || uid !== g.guild.owner_id) return reply(NO_PERM);
  const update = async (note) => {
    // Gateway への取り直しの依頼は Render を往復するので、応答のあとで(3秒以内に応答するため)
    if (await saveRg(env, gid, cfg)) ctx.waitUntil(pokeGateway(env));
    return json({ type: 7, data: await roleguardPanel(env, gid, note, { user: uid, g, cfg }) });
  };

  if (id === "rg_p:roles") {
    const roles = new Map(g.guild.roles.map((r) => [r.id, r]));
    const picked = [...new Set(i.data.values ?? [])];
    const bad = picked.filter((rid) => rid === gid || roles.get(rid)?.managed);
    cfg.roles = picked.filter((rid) => !bad.includes(rid)).slice(0, MAX_ROLES);
    const parts = [cfg.roles.length ? `✅ 保護するロールを ${cfg.roles.length}個にしました: ${R(cfg.roles)}` : "保護するロールを外しました。"];
    if (bad.length) parts.push(`⚠️ @everyone・bot や連携サービスの管理ロールは保護できないので除きました。`);
    if (cfg.roles.length && !cfg.enabled) parts.push("「⬜ オフ(押すとオン)」を押すと保護が始まります。");
    return update(parts.join("\n"));
  }
  if (id === "rg_p:on") {
    cfg.enabled = !cfg.enabled;
    if (!cfg.enabled) return update("ロール保護をオフにしました。");
    return update(guarding(cfg) ? "✅ ロール保護をオンにしました。保護するロールを付けられるのは、オーナーだけになります。" : "⚠️ オンにしましたが、保護するロールがありません。ロールを選ぶか、「管理者権限のロールも保護」をオンにしてください。");
  }
  if (id === "rg_p:admin") {
    cfg.admin = !cfg.admin;
    return update(cfg.admin ? "✅ 管理者権限を持つロールも、選ばなくても保護します。" : "選んだロールだけ保護します(管理者権限のロールでも、選んでいなければ保護しません)。");
  }
  if (id === "rg_p:dm") {
    cfg.ownerDm = !cfg.ownerDm;
    return update(cfg.ownerDm ? "✅ 取り消すたびにオーナーへ DM を送ります(1分に1回まで)。" : "オーナーへの DM は、取り消せなかったときだけ送ります。");
  }
  return reply("未対応の操作です。");
}

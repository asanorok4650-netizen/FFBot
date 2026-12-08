// Botグループの検出と付与
// botの見つけ方(特権インテントなしでも動くように2通り):
//   1. botを招待したときに自動で作られる管理ロール(tags.bot_id)… サーバー情報のロール一覧から分かる。権限なしで招待されたbotには、このロールがない
//   2. メンバー一覧(GET /guilds/{id}/members)… Server Members Intent が有効なときだけ取れる。どのbotがBotロールを持っているかまで分かる(先頭1000人まで)
import { dc } from "../../lib/discord.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ロールを1つ付ける。レート制限(429)は待って、参加直後でまだメンバーがいない(404)ときは少し待って、数回やり直す。{ ok, status }
export async function putRole(env, gid, uid, rid, reason) {
  let status = 0;
  for (let n = 0; n < 3; n++) {
    const r = await dc(env, `/guilds/${gid}/members/${uid}/roles/${rid}`, { method: "PUT", headers: { "X-Audit-Log-Reason": encodeURIComponent(reason) } });
    status = r.status;
    if (r.ok) return { ok: true, status };
    if (r.status === 429) await sleep(Math.min((await r.json().catch(() => ({}))).retry_after ?? 1, 5) * 1000);
    else if (r.status === 404 && n < 2) await sleep(1500);
    else break;
  }
  return { ok: false, status };
}

// サーバーのbotを探す。Discord APIは2〜3回。
// 戻り値: { error } か { roles(Map), top(botの一番上のロールの位置), bots: Map<botId, hasRole(true/false/null=分からない)>, membersOk }
export async function detect(env, gid, roleId) {
  const gr = await dc(env, `/guilds/${gid}`);
  if (!gr.ok) return { error: gr.status };
  const guild = await gr.json();
  const roles = new Map(guild.roles.map((r) => [r.id, r]));
  const bots = new Map();
  for (const r of guild.roles) if (r.tags?.bot_id) bots.set(r.tags.bot_id, null);

  let mine = null;
  const mr = await dc(env, `/guilds/${gid}/members?limit=1000`);
  const membersOk = mr.ok;
  if (membersOk) {
    for (const m of await mr.json()) {
      if (m.user?.id === env.DISCORD_APP_ID) mine = m.roles;
      if (m.user?.bot) bots.set(m.user.id, roleId ? m.roles.includes(roleId) : null);
    }
  }
  if (!mine) {
    const me = await dc(env, `/guilds/${gid}/members/${env.DISCORD_APP_ID}`);
    mine = me.ok ? (await me.json()).roles : [];
  }
  const top = Math.max(0, ...mine.map((id) => roles.get(id)?.position ?? 0));
  return { roles, top, bots, membersOk };
}

// Botロールの問題(付けられない理由)。なければ ""
export function roleIssue(d, roleId, gid) {
  const r = d.roles.get(roleId);
  if (!r) return "⚠️ Botロールが見つかりません(削除された可能性)。選び直してください。";
  if (roleId === gid || r.managed) return "⚠️ このロールは付与できません(@everyone・botや連携サービスの管理ロール)。";
  if (r.position >= d.top) return `⚠️ <@&${roleId}> はbotのロールと同じか上にあるため、付与できません。サーバー設定 → ロール で、botのロールを上に移動してください。`;
  return "";
}

// 検出したbotにBotロールを付ける。force: 前に付けた(known)botにも付け直す(持っているのが分かるbotは除く)
// limit: 付与に使ってよいDiscord APIの回数。戻り値: { error } か { added, failed, rest(回数が足りず残ったbot), known(更新後), used, d }
export async function sync(env, gid, cfg, { force = false, limit = 40, reason = "/secure panel(Botグループ)" } = {}) {
  const d = await detect(env, gid, cfg.roleId);
  let used = d.membersOk ? 2 : 3;
  if (d.error) return { error: `サーバー情報を取得できませんでした(${d.error})`, used: 1 };
  const issue = roleIssue(d, cfg.roleId, gid);
  if (issue) return { error: issue, used, d };

  const known = new Set(cfg.known);
  const todo = [];
  for (const [id, has] of d.bots) {
    if (has === true) known.add(id);
    else if (has === false || force || !known.has(id)) todo.push(id);
  }
  const added = [];
  const failed = [];
  for (const id of todo.slice(0, limit)) {
    used++;
    const r = await putRole(env, gid, id, cfg.roleId, reason);
    if (r.ok) {
      added.push(id);
      known.add(id);
    } else failed.push({ id, status: r.status });
  }
  // いなくなったbotは覚えておかない(検出できた範囲だけで判断する。メンバー一覧が取れないときは消さない)
  const now = d.membersOk ? [...known].filter((id) => d.bots.has(id)) : [...known];
  return { added, failed, rest: todo.slice(limit), known: now, used, d };
}

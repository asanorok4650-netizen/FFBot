// Botグループ(/secure panel のBotグループ): サーバーにいるbot全員に、共通のBotロール(権限なしの見た目用)を自動で付けて、まとめて管理しやすくする
// 設定は /secure panel のBotグループの編集パネル(panel.js)で行う。このモジュールにスラッシュコマンドはない
//   ・リアルタイム: Gateway(Render)が、botの参加(GUILD_MEMBER_ADD。Server Members Intent が必要)と、
//     botの管理ロールの作成(GUILD_ROLE_CREATE。特権インテント不要)を BOT_JOIN として転送する
//   ・取りこぼし: 毎分のcronで、サーバーごとに1時間に1回、botを探して付ける(core.js sync)
import { reply } from "../../lib/interactions.js";
import { secureLog } from "../secure/store.js";
import { loadBg, saveBg, autoActive, activeGuilds, ROLE_BODY } from "./config.js";
import { putRole, sync } from "./core.js";
import { handlePanel } from "./panel.js";

export const prefix = "botgroup_";
export const key = "botgroup"; // /internal/targets での名前(command がないため)

const SYNC_EVERY_MIN = 60;

// Gateway(Render)が転送前の絞り込みに使う一覧: { guildIds: [自動付与がオンのサーバー] }
export async function gatewayTargets(env) {
  return { guildIds: await activeGuilds(env) };
}

export async function handleComponent(i, env, ctx) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  return handlePanel(i, env, ctx);
}

// event: { type: "BOT_JOIN", guild_id, bot_id }
export async function handleGatewayEvent(event, env) {
  if (event.type !== "BOT_JOIN" || !event.guild_id || !event.bot_id) return;
  const gid = event.guild_id;
  const cfg = await loadBg(env, gid);
  if (!autoActive(cfg) || cfg.known.includes(event.bot_id)) return;
  const r = await putRole(env, gid, event.bot_id, cfg.roleId, "/secure panel(Botグループ): botの参加");
  if (r.ok) await saveBg(env, gid, { ...(await loadBg(env, gid)), known: [...new Set([...cfg.known, event.bot_id])] });
  await secureLog(env, gid, {
    title: r.ok ? "🤖 新しいbotにBotロールを付与" : "⚠️ 新しいbotにBotロールを付けられませんでした",
    description: r.ok
      ? `<@${event.bot_id}> に <@&${cfg.roleId}> を付けました。`
      : `<@${event.bot_id}>(${r.status}): botの「ロールの管理」権限と、<@&${cfg.roleId}> がbotのロールより下にあるか確認してください。1時間以内にもう一度試します。`,
    color: r.ok ? ROLE_BODY.color : 0xed4245,
  });
}

// サーバーIDから決まる数字(同期の番をずらすのに使う)
const slotOf = (gid, n) => [...gid].reduce((a, ch) => a + ch.charCodeAt(0), 0) % n;

// cron(毎分): 自動付与がオンのサーバーを、サーバーごとに1時間に1回同期する(Gatewayの取りこぼし・Gatewayを使わない場合の予備)
export async function scheduled(env, budget) {
  const minute = Math.floor(Date.now() / 60_000);
  for (const gid of await activeGuilds(env)) {
    if ((minute + slotOf(gid, SYNC_EVERY_MIN)) % SYNC_EVERY_MIN !== 0) continue;
    if (budget.left < 5) break;
    try {
      const cfg = await loadBg(env, gid);
      if (!autoActive(cfg)) continue;
      const res = await sync(env, gid, cfg, { limit: budget.left - 3, reason: "/secure panel(Botグループ): 自動付与" });
      budget.left -= res.used;
      if (res.error) {
        console.warn(`botgroup: guild ${gid}: ${res.error}`);
        continue;
      }
      if (res.known.join() !== cfg.known.join()) await saveBg(env, gid, { ...(await loadBg(env, gid)), known: res.known });
      if (res.added.length) {
        await secureLog(env, gid, { title: "🤖 Botロールを付与(自動)", description: `<@&${cfg.roleId}> を付けました: ${res.added.map((id) => `<@${id}>`).join(" ")}`, color: ROLE_BODY.color });
        budget.left--;
      }
    } catch (e) {
      console.error(`botgroup: guild ${gid}: ${e.message}`);
    }
  }
}

// Anti-Nuke(/secure panel の Anti-Nuke): 管理操作(チャンネル・ロールの大量削除/作成、大量BAN/キック、Webhook、危険な権限の付与、bot の追加、サーバー設定の変更)を見張る
// 管理者・ほかの bot も監視の対象(オーナー・信頼するユーザー・FFBot 自身は除く)。設定とボタンを操作できるのもオーナーと信頼するユーザーだけ
// 事件の種類に応じて操作した人を隔離し(quarantine.js)、隔離を勝手に解く操作も見張る
// 数えるのは Gateway(Render)のメモリ(gateway/antinuke.js。判定は rules.js を共有)。Worker に届くのは、しきい値を超えたとき(NUKE)と、その後の操作(NUKE_MORE)だけ
// 設定は /secure panel の Anti-Nuke の編集パネル(panel.js)で行う。このモジュールにスラッシュコマンドはない
//
// custom_id: an_p:…(パネル)/ an_m:…(モーダル)/ an_b:rel|ok:<事件>(ログのボタン)
import { reply } from "../../lib/interactions.js";
import { anIndex } from "./config.js";
import { handleNuke, handleNukeMore, handleButton } from "./core.js";
import { handlePanel } from "./panel.js";
import { purgeIncidents, quarantinedByGuild } from "./store.js";

export const prefix = "an_";
export const key = "antinuke"; // /internal/targets での名前(command がないため)

const RETENTION_DAYS = 30;

// Gateway(Render)に渡す監視の設定: { [サーバーID]: { t: 信頼するユーザー, k: { 種類: 件数 }, w: 秒, qr: 隔離ロール, q: 隔離中の人 } }
export async function gatewayTargets(env) {
  const guilds = await anIndex(env);
  let q = {};
  try {
    q = await quarantinedByGuild(env);
  } catch {
    // マイグレーション 012-antinuke-quarantine.sql が未適用
  }
  for (const [gid, g] of Object.entries(guilds)) if (q[gid]) g.q = q[gid];
  return { guilds };
}

export async function handleComponent(i, env, ctx) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  if (i.data.custom_id?.startsWith("an_b:")) return handleButton(i, env, ctx);
  return handlePanel(i, env, ctx);
}

export async function handleGatewayEvent(event, env) {
  if (event.type === "NUKE") return handleNuke(event, env);
  if (event.type === "NUKE_MORE") return handleNukeMore(event, env);
}

// 30日を過ぎた事件を1日1回消す
export async function scheduled(env) {
  const now = new Date();
  if (now.getUTCHours() !== 19 || now.getUTCMinutes() !== 23) return;
  try {
    await purgeIncidents(env, now.getTime() - RETENTION_DAYS * 86_400_000);
  } catch {
    // マイグレーション 011-antinuke.sql が未適用
  }
}

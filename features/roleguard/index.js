// ロール保護(/secure panel のロール保護): 指定したロール(と、選べば管理者権限を持つすべてのロール)を、サーバーのオーナーだけが付けられるようにする
// オーナー以外(管理者・ほかの bot・FFBot の /rr や認証などの機能)が付けたら、すぐに外してセキュリティログに記録し、オーナーに DM する
// 管理者権限のロールも保護するときは、オーナー以外がロールに管理者権限を足す(ロールの作成・編集)のも取り消す(管理者権限だけを外す)
// 判定は Gateway(Render)が監査ログのイベントで行い(rules.js を共有)、当てはまったときだけ ROLE_GUARD を送る。取り消しは core.js
// 設定は /secure panel のロール保護の編集パネル(panel.js。オーナーだけが変更できる)で行う。このモジュールにスラッシュコマンドはない
// 何も保存しない(設定だけ。取り消した記録はセキュリティログのメッセージだけ)
//
// custom_id: rg_p:…(パネル)
import { reply } from "../../lib/interactions.js";
import { rgIndex } from "./config.js";
import { handleRoleGuard } from "./core.js";
import { handlePanel } from "./panel.js";

export const prefix = "rg_";
export const key = "roleguard"; // /internal/targets での名前(command がないため)

// Gateway(Render)に渡す設定: { guilds: { [サーバーID]: { r: 保護するロール, a: 管理者権限のロールも保護するか } } }
export async function gatewayTargets(env) {
  return { guilds: await rgIndex(env) };
}

export async function handleComponent(i, env, ctx) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  return handlePanel(i, env, ctx);
}

export async function handleGatewayEvent(event, env) {
  if (event.type === "ROLE_GUARD") return handleRoleGuard(event, env);
}

// 権限スキャン(/secure panel の権限スキャン): 高度な権限(管理者・サーバーの管理・ロールの管理 など)を持つロールを探して警告し、パネルから権限を外せる
// このモジュールにスラッシュコマンドはない(/secure panel の権限スキャンは features/secure が開く)。何も保存しないので D1 も不要
import { reply } from "../../lib/interactions.js";
import { handlePanel } from "./panel.js";

export const prefix = "permscan_";

export async function handleComponent(i, env, ctx) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  return handlePanel(i, env, ctx);
}

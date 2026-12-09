// 荒らし対策(Heat。/secure panel の荒らし対策): 投稿ごとに Heat がたまり、時間で減る。処罰ラインを超えたら自動で処罰、レポートラインを超えたらログに上位の一覧
// Heat の計算は Gateway(Render)のメモリで行う(score.js を共有。本文は保存しない)。Worker に届くのは、ラインを超えたときの HEAT / HEAT_REPORT だけ
// 設定は /secure panel の荒らし対策の編集パネル(panel.js)で行う。このモジュールにスラッシュコマンドはない
//
// custom_id: heat_p:…(パネル)/ heat_m:…(モーダル)
import { reply } from "../../lib/interactions.js";
import { heatIndex } from "./config.js";
import { handleHeat, handleReport } from "./core.js";
import { handlePanel } from "./panel.js";

export const prefix = "heat_";
export const key = "heat"; // /internal/targets での名前(command がないため)

// Gateway(Render)に渡す判定用の設定: { [サーバーID]: { v: 最終値, xr: 見ないロール, xc: 見ないチャンネル, bl: ブラックリスト, oi: このサーバーの招待を許可 } }
export async function gatewayTargets(env) {
  return { guilds: await heatIndex(env) };
}

export async function handleComponent(i, env, ctx) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  return handlePanel(i, env, ctx);
}

export async function handleGatewayEvent(event, env) {
  if (event.type === "HEAT") return handleHeat(event, env);
  if (event.type === "HEAT_REPORT") return handleReport(event, env);
}

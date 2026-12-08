// ロックダウン(/secure panel のロックダウン): 緊急時に @everyone の送信などを、対象のチャンネルでまとめて止める・元に戻す
// 設定・開始・解除は /secure panel のロックダウンの編集パネル(panel.js)で行う。このモジュールにスラッシュコマンドはない
// 1回で終わらない分(チャンネルが多いサーバー)は、毎分のcronが続きを処理する(core.js)
import { reply } from "../../lib/interactions.js";
import { handlePanel } from "./panel.js";
import { continueAll } from "./core.js";
import { activeGuilds } from "./store.js";

export const prefix = "lockdown_";

// 毎分: 処理が残っているサーバーを進める。features の並びでbumpより前に置き、budget を先に使う(緊急のため)
export const scheduled = (env, budget) => continueAll(env, budget, activeGuilds);

export async function handleComponent(i, env, ctx) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  return handlePanel(i, env, ctx);
}

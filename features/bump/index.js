// /bump カテゴリ: bump検知・通知(/bump panel の編集パネル)と、毎分のcron、Gatewayからのリアルタイム検知
// 機能の入口。worker.js は features/index.js の一覧からここを呼ぶ
import { json, reply, canManage } from "../../lib/interactions.js";
import { loadCfg, boardsOf } from "./store.js";
import { runCron } from "./notify.js";
import { bumpPanel, handlePanel } from "./panel.js";

export { command } from "./command.js";
export { handleGatewayEvent } from "./realtime.js";
export const prefix = "bump:"; // 編集パネルの部品の custom_id の先頭

// cron(毎分)で呼ばれる
export const scheduled = (env, budget) => runCron(env, { budget });

// Gateway(Render)が転送前の絞り込みに使う一覧: { [サーバーID]: { channelId, botIds } }
// 設定済みのサーバー・通知チャンネル・有効なボードのbotだけを転送すれば足りる
export async function gatewayTargets(env) {
  const cfg = await loadCfg(env);
  return Object.fromEntries(
    Object.entries(cfg).map(([gid, c]) => [gid, { channelId: c.channelId, botIds: boardsOf(c).map((b) => b.botId) }])
  );
}

export async function handleCommand(i, env) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  if (!canManage(i)) return reply("このコマンドには「サーバーの管理」権限が必要です。");
  if (i.data.options?.[0]?.name !== "panel") return reply("未対応のコマンドです。");
  return json({ type: 4, data: { ...(await bumpPanel(env, i.guild_id)), flags: 64 } });
}

export async function handleComponent(i, env, ctx) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  return handlePanel(i, env, ctx);
}

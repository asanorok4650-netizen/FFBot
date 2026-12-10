// Anti-Join Raid(/secure panel の Anti-Join Raid): 参加ごとにサーバーの「参加の Heat」がたまり、ラインを超えたら大量参加(レイド)とみなしてログを送り、選んだ対応を行う
// 対応(複数選べる。既定はログだけ): 招待の一時停止(Discord の incident-actions)/ 認証パネルの一時停止(features/verify が state.js の verifyPaused を見る)
// 参加の Heat の計算は Gateway(Render)のメモリで行う(features/joingate/rules.js を共有)。Join Gate の条件に当てはまった参加は多めに加点する
// Gateway に渡す設定は、Join Gate の分と合わせて features/joingate/targets.js にまとめる(/internal/targets は joingate の名前で返す)
// 対応中の状態は KV に期限つきで置く(state.js)。時間がたつと自動で終わるので、cron はいらない
//
// custom_id: jr_p:…(パネル)/ jr_b:…(ログのボタン)
import { reply } from "../../lib/interactions.js";
import { handleRaid, handleMore, handleLogButton } from "./core.js";
import { handlePanel } from "./panel.js";

export const prefix = "jr_";

export async function handleComponent(i, env, ctx) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  if (i.data.custom_id.startsWith("jr_b:")) return handleLogButton(i, env, ctx);
  return handlePanel(i, env, ctx);
}

export async function handleGatewayEvent(event, env) {
  if (event.type === "JOIN_RAID") return handleRaid(event, env);
  if (event.type === "JOIN_RAID_MORE") return handleMore(event, env);
}

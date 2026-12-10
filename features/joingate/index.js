// Join Gate(/secure panel の Join Gate): 参加したアカウントが条件(作成からの日数・プロフィール画像・名前の招待リンクや禁止の語など)に当てはまるかを確かめ、ログに出す
// 確認は Gateway(Render)のメモリで行う(rules.js を共有。名前などは保存しない)。Worker に届くのは、当てはまった人のまとめ(JOIN_GATE)だけ
// 当てはまったことは Anti-Join Raid(features/joinraid)の参加の Heat にも加点する(Gateway 側で計算)
// Gateway に渡す設定は、Anti-Join Raid の分と合わせて targets.js の1キーにまとめ、/internal/targets の joingate で返す
// 設定は /secure panel の Join Gate の編集パネル(panel.js)で行う。このモジュールにスラッシュコマンドはない
//
// custom_id: jg_p:…(パネル)/ jg_m:…(モーダル)
import { reply } from "../../lib/interactions.js";
import { joinIndex } from "./targets.js";
import { handleGate } from "./core.js";
import { handlePanel } from "./panel.js";

export const prefix = "jg_";
export const key = "joingate"; // /internal/targets での名前(command がないため)

// { guilds: { [サーバーID]: { g?: Join Gate の設定, r?: Anti-Join Raid の設定 } } }
export async function gatewayTargets(env) {
  return { guilds: await joinIndex(env) };
}

export async function handleComponent(i, env, ctx) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  return handlePanel(i, env, ctx);
}

export async function handleGatewayEvent(event, env) {
  if (event.type === "JOIN_GATE") return handleGate(event, env);
}

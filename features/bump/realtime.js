// bump検知のリアルタイム化: Gateway(Render)から転送された掲示板botのメッセージを受けて、すぐに感謝メッセージを送り、待機に入る
// 判定ルールは cron(notify.js の tick)と同じ。cronは取りこぼし用のバックアップとして残している
import { send, textOf } from "../../lib/discord.js";
import { loadCfg, loadState, updateGuildState, boardsOf } from "./store.js";
import { thanksBody } from "./notify.js";

// スノーフレークIDから作成時刻(ms)を計算する(timestampが無いときの保険)
const snowflakeMs = (id) => Number((BigInt(id) >> 22n) + 1420070400000n);

export async function handleGatewayEvent(event, env) {
  if (event.type !== "MESSAGE_CREATE" && event.type !== "MESSAGE_UPDATE") return;

  // 設定済みのサーバーの、通知チャンネルでの投稿だけを対象にする(cronと同じ)
  const gid = event.guild_id;
  const c = (await loadCfg(env))[gid];
  if (!c || c.channelId !== event.channel_id) return;

  const b = boardsOf(c).find((x) => x.botId === event.author_id);
  if (!b || !textOf(event).includes(b.keyword)) return; // 「考え中」などの途中経過・クールダウンやエラーの返事は無視

  const t = Date.parse(event.timestamp) || snowflakeMs(event.message_id);

  // 同じメッセージの編集イベントが何度来ても、KVを書かずに終わらせる
  const cur = (await loadState(env))[gid]?.[b.key];
  if (cur && (cur.phase === "cooldown" || t <= (cur.lastSeen ?? 0))) return;

  // 先に状態を待機にして保存する(cronが同じbumpを二重に処理しないように、送信より前)
  let first = false;
  await updateGuildState(env, gid, (gs) => {
    const s = (gs[b.key] ??= { phase: "watching", lastSeen: 0 });
    if (s.phase === "cooldown" || t <= (s.lastSeen ?? 0)) return;
    Object.assign(s, { phase: "cooldown", bumpedAt: t, lastSeen: t });
    first = true;
  });
  if (!first) return;

  // 感謝メッセージは失敗しても、待機(2時間後の通知)のほうが大事なのでこのまま進む
  const r = await send(env, event.channel_id, thanksBody(b, event.interaction_user_id));
  if (!r.ok) console.warn(`guild ${gid} board ${b.key}: 感謝メッセージの送信に失敗 (Discord API ${r.status})`);
}

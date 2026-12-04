// bump検知のリアルタイム化: Gateway(Render)から転送された掲示板botのメッセージを受けて、すぐに感謝メッセージを送り、待機に入る
// 判定ルールは cron(notify.js の tick)と同じ。cronは取りこぼしのバックアップとして残している
// 「最初に処理したのはどちらか」は store.js の claimBump(D1)が原子的に決めるので、CREATE/UPDATEの同時到着やcronとの競合でも感謝は1回だけ
import { send, textOf } from "../../lib/discord.js";
import { loadCfg, ensureRow, claimBump, boardsOf } from "./store.js";
import { thanksBody, runCron } from "./notify.js";

// スノーフレークIDから作成時刻(ms)を計算する(timestampが無いときの保険)
const snowflakeMs = (id) => Number((BigInt(id) >> 22n) + 1420070400000n);

export async function handleGatewayEvent(event, env) {
  // Gatewayの起動・再接続(READY): 止まっていた間に起きたbumpを取りこぼしていないか、全サーバー分をすぐ確認する。
  // cronの予備取得を前倒しするだけで、感謝・通知は claimBump / claimNotify で原子的に取るので、通常のcronと重なっても二重にならない
  if (event.type === "READY") return runCron(env, { forcePoll: true });

  if (event.type !== "MESSAGE_CREATE" && event.type !== "MESSAGE_UPDATE") return;

  // 設定済みのサーバーの、通知チャンネルでの投稿だけを対象にする(cronと同じ)
  const gid = event.guild_id;
  const c = (await loadCfg(env))[gid];
  if (!c || c.channelId !== event.channel_id) return;

  const b = boardsOf(c).find((x) => x.botId === event.author_id);
  if (!b || !textOf(event).includes(b.keyword)) return; // 「考え中」などの途中経過・クールダウンやエラーの返事は無視

  const t = Date.parse(event.timestamp) || snowflakeMs(event.message_id);

  // 行がなければ作ってから(lastSeen=0: いま起きたbumpなので拾ってよい)、監視中→待機を取りにいく。
  // 同じbumpの編集イベントや、すでにcronが処理したbumpは取れずに終わる
  await ensureRow(env, gid, b.key, 0);
  if (!(await claimBump(env, gid, b.key, t))) return;

  // 感謝メッセージは失敗しても、待機(2時間後の通知)のほうが大事なのでこのまま進む
  const r = await send(env, event.channel_id, thanksBody(b, event.interaction_user_id));
  if (!r.ok) console.warn(`guild ${gid} board ${b.key}: 感謝メッセージの送信に失敗 (Discord API ${r.status})`);
}

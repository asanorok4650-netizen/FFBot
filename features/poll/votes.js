// 投票(/poll)のリアクションの処理。Gateway(Render)から転送された REACTION_ADD / REACTION_REMOVE を受ける
// 転送はリアクションロール(/rr)の仕組みを使う(受付中の投票のメッセージIDを、/rr の転送先の一覧に足している。features/rr/index.js)
//   付けた: 選択肢なら票を足し、その人の票が最大数を超えたら、いちばん古い票を消してそのリアクションも外す(Discord API 1回)
//           選択肢以外の絵文字は、設定(strip)なら外す。投票できるロールを持たない人のリアクションも外す
//   外した: その票を取り消す。bot が外したことで届く「外した」は、すでに消した票なので何もしない
// 連打すると、届いた順と押した順が入れ替わる(Worker はイベントを並べて処理する)。票は Gateway が受け取った時刻(event.at)の順に扱い、
// 外した記録も残す(store.js)。古い Gateway は at を送らないので、Worker が受け取った時刻で代わりにする
// Discord APIは、ふつうの投票なら0回。外すときだけ1回(投票できるロールの確認に、古い Gateway ではメンバーの取得が1回増える)
import { dc } from "../../lib/discord.js";
import { emojiKeyOf } from "../rr/emoji.js";
import { getPoll, addVote, removeVote, isVote } from "./store.js";
import { react } from "./core.js";

const ID = /^\d{15,25}$/;
const apiOf = (e) => (e?.id ? `${e.name ?? "_"}:${e.id}` : encodeURIComponent(e?.name ?? ""));

// event: { type: REACTION_ADD / REACTION_REMOVE, guild_id, channel_id, message_id, user_id, emoji: { id, name }, roles?(付けた人のロール), at?(Gateway が受け取った時刻 ms) }
export async function onReaction(event, env) {
  if (!ID.test(event.message_id ?? "") || !ID.test(event.user_id ?? "") || event.user_id === env.DISCORD_APP_ID) return;
  const p = await getPoll(env, event.message_id);
  if (!p || p.status !== "open" || p.guild_id !== event.guild_id) return;
  const key = emojiKeyOf(event.emoji);
  const opt = p.options.find((o) => o.k === key);
  const at = Number.isSafeInteger(event.at) && event.at > 0 ? event.at : Date.now();

  if (event.type === "REACTION_REMOVE") {
    if (opt) await removeVote(env, p.message_id, event.user_id, key, at);
    return;
  }
  const takeBack = () => react(env, p.channel_id, p.message_id, apiOf(event.emoji), "DELETE", event.user_id);
  if (!opt) {
    if (p.strip) await takeBack();
    return;
  }
  if (p.voter_role) {
    let roles = Array.isArray(event.roles) ? event.roles : null;
    if (!roles) {
      const mr = await dc(env, `/guilds/${p.guild_id}/members/${event.user_id}`);
      if (mr.status === 404) roles = []; // サーバーにいない
      else if (!mr.ok) return; // レート制限などで確かめられないときは、外さずに数えもしない
      else roles = (await mr.json()).roles ?? [];
    }
    if (!roles.includes(p.voter_role)) return takeBack();
  }
  const removed = await addVote(env, p.message_id, event.user_id, key, p.max_choices, at);
  for (const k of removed) {
    const o = p.options.find((x) => x.k === k);
    // レート制限で待っている間に付け直されて、また票になっていたら外さない
    if (o) await react(env, p.channel_id, p.message_id, o.a, "DELETE", event.user_id, async () => !(await isVote(env, p.message_id, event.user_id, k)));
  }
}

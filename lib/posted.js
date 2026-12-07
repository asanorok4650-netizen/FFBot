// 送信済みのパネル(認証・チケット作成)を覚えておき、文面を変えたら書き換える
// posts: [{ c: チャンネルID, m: メッセージID }](新しい順、最大 MAX_POSTS。それより古いものは自動では書き換えない)
import { dc, send } from "./discord.js";

export const MAX_POSTS = 5;
const C = (ids) => ids.map((id) => `<#${id}>`).join(" ");

// チャンネルにパネルを出す。そのチャンネルに送り済みなら書き換え、なければ(消されていたら)新しく送る
// 戻り値: { ok, status, edited, posts(更新後の一覧) }
export async function putPanel(env, posts, channelId, body) {
  const old = posts.find((p) => p.c === channelId);
  if (old) {
    const r = await dc(env, `/channels/${channelId}/messages/${old.m}`, { method: "PATCH", body: JSON.stringify(body) });
    if (r.ok) return { ok: true, edited: true, posts };
    if (r.status !== 404) return { ok: false, status: r.status, posts };
  }
  const r = await send(env, channelId, body);
  if (!r.ok) return { ok: false, status: r.status, posts };
  const m = (await r.json()).id;
  return { ok: true, edited: false, posts: [{ c: channelId, m }, ...posts.filter((p) => p.c !== channelId)].slice(0, MAX_POSTS) };
}

// 送り済みのパネルをすべて書き換える。消されていたものは一覧から外す
// 戻り値: { posts, note }(note は結果の文。送り済みがなければ空)
export async function refreshPanels(env, posts, body) {
  const edited = [];
  const gone = [];
  const ng = [];
  for (const p of posts) {
    const r = await dc(env, `/channels/${p.c}/messages/${p.m}`, { method: "PATCH", body: JSON.stringify(body) });
    if (r.ok) edited.push(p.c);
    else if (r.status === 404) gone.push(p.c);
    else ng.push(p.c);
  }
  const note = [
    edited.length ? `✅ 送信済みのパネルを書き換えました: ${C(edited)}` : "",
    gone.length ? `送信済みのパネルが見つからなかったので、一覧から外しました(削除された可能性): ${C(gone)}` : "",
    ng.length ? `⚠️ 書き換えられませんでした: ${C(ng)}(botの「チャンネルを見る」権限を確認してください)` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return { posts: posts.filter((p) => !gone.includes(p.c)), note };
}

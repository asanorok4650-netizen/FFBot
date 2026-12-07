const API = "https://discord.com/api/v10";

// Discord REST API。init.headers で追加・上書きできる(監査ログの理由など)。FormData を送るときは Content-Type を付けない(fetchが境界付きで付ける)
export const dc = (env, path, init = {}) =>
  fetch(API + path, {
    ...init,
    headers: {
      Authorization: `Bot ${env.DISCORD_TOKEN}`,
      ...(init.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      ...init.headers,
    },
  });

export const send = (env, ch, body) =>
  dc(env, `/channels/${ch}/messages`, { method: "POST", body: JSON.stringify(body) });

// 「考え中」(deferred)で返したインタラクションの元メッセージを書き換える(Webhook経由なのでbotトークンは不要)
// body が文字列なら本文だけ(1900文字まで、メンションは飛ばさない)
export const editOriginal = (i, body) =>
  fetch(`${API}/webhooks/${i.application_id}/${i.token}/messages/@original`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(typeof body === "string" ? { content: body.slice(0, 1900), allowed_mentions: { parse: [] } } : body),
  });

// 判定用テキスト。content / embed(title, description, fields, footerなど全部) / components(Components V2を含む)
// をJSON文字列にしてまるごと検索する。ボードごとの形式の違いを気にしないで済む
export const textOf = (m) => JSON.stringify([m.content, m.embeds, m.components]);

// スラッシュコマンドを実行した人(bumpした人)。見つからなければ null
export const bumperOf = (m) => (m.interaction_metadata ?? m.interaction)?.user ?? null;

// 新しい順に最大 pages*100 件まで遡って取得する
export async function fetchHistory(env, channelId, pages = 3) {
  const out = [];
  let before;
  for (let i = 0; i < pages; i++) {
    const r = await dc(env, `/channels/${channelId}/messages?limit=100` + (before ? `&before=${before}` : ""));
    if (!r.ok) throw new Error(`Discord API ${r.status}`);
    const batch = await r.json();
    out.push(...batch);
    if (batch.length < 100) break;
    before = batch[batch.length - 1].id;
  }
  return out;
}

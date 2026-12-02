export const dc = (env, path, init = {}) =>
  fetch("https://discord.com/api/v10" + path, {
    ...init,
    headers: {
      Authorization: `Bot ${env.DISCORD_TOKEN}`,
      "Content-Type": "application/json",
    },
  });

export const send = (env, ch, body) =>
  dc(env, `/channels/${ch}/messages`, { method: "POST", body: JSON.stringify(body) });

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

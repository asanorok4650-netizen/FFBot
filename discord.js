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

// content と embed の title/description をまとめた判定用テキスト
export const textOf = (m) =>
  [m.content, ...(m.embeds || []).flatMap((e) => [e.title, e.description])].join("\n");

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

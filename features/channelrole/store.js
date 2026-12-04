// /channelrole のダッシュボード用: 選択中の内容(チャンネル・ロール・モード)をD1に覆えておく
// セレクトメニューの操作では、変えたメニューの値だけが届くので、他のメニューの選択をここから復元する(メッセージIDがキー)
const DAY = 24 * 60 * 60 * 1000;
const COLS = ["channels", "roles", "mode"];

const list = (s) => {
  try {
    const a = JSON.parse(s);
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
};

export async function getSession(env, mid) {
  const r = await env.DB.prepare("SELECT channels, roles, mode FROM cr_sessions WHERE message_id = ?").bind(mid).first();
  return { channels: list(r?.channels), roles: list(r?.roles), mode: r?.mode ?? null };
}

// 変えた項目だけを書く(ほぼ同時に別のメニューを操作しても、お互いの選択を消さない)。古い行はついでに消す
// patch 例: { channels: [...] } / { mode: "deny" } / { channels: [], roles: [], mode: null }
export async function patchSession(env, mid, patch) {
  const keys = Object.keys(patch).filter((k) => COLS.includes(k));
  if (!keys.length) return;
  const now = Date.now();
  const vals = keys.map((k) => (k === "mode" ? patch[k] : JSON.stringify(patch[k])));
  const sql =
    `INSERT INTO cr_sessions (message_id, ${keys.join(", ")}, updated_at) VALUES (?, ${keys.map(() => "?").join(", ")}, ?) ` +
    `ON CONFLICT (message_id) DO UPDATE SET ${keys.map((k) => `${k} = excluded.${k}`).join(", ")}, updated_at = excluded.updated_at`;
  await env.DB.batch([env.DB.prepare(sql).bind(mid, ...vals, now), env.DB.prepare("DELETE FROM cr_sessions WHERE updated_at < ?").bind(now - DAY)]);
}

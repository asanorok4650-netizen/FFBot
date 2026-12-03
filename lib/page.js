export const fmt = (t) =>
  new Date(t).toLocaleString("ja-JP", {
    timeZone: "Asia/Tokyo",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// 招待に付ける権限: チャンネルを見る / メッセージ送信 / 埋め込みリンク / メッセージ履歴を読む / 全ロールにメンション
const PERMS = 216064;

// 案内ページ。サーバーごとの情報は出さない(設定や状態は /bump status で本人だけに見せる)
export function renderLanding({ appId }) {
  const invite = appId
    ? `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(appId)}&permissions=${PERMS}&scope=bot%20applications.commands`
    : "";
  const btn = invite
    ? `<p><a class="btn" href="${esc(invite)}">サーバーに招待する</a></p>`
    : "<p>DISCORD_APP_ID が未設定のため、招待リンクを作れません。</p>";

  return `<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>bump-notifier</title>
<style>body{font-family:sans-serif;margin:2rem;max-width:40rem;line-height:1.7}.btn{display:inline-block;background:#5865f2;color:#fff;padding:.6rem 1.2rem;border-radius:6px;text-decoration:none}code{background:#eee;padding:.1rem .3rem;border-radius:4px}</style>
</head><body><h1>bump-notifier</h1>
<p>ディス速・DCafe・DISBOARD のbumpを検知して、2時間後に通知するbotです。</p>
${btn}
<h2>使い方</h2>
<ol>
<li>botをサーバーに招待します</li>
<li><code>/bump setup channel:#通知チャンネル role:@ロール</code> を実行します（要「サーバーの管理」権限）</li>
<li>必要なら <code>/bump backfill</code> で過去のbumpから通知を予約します</li>
</ol>
<p><code>/bump status</code> で現在の設定と次の通知予定、<code>/bump disable</code> で停止できます。</p>
</body></html>`;
}

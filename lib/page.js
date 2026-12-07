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

// 招待に付ける権限(全機能で使うもの)
//   bump   : チャンネルを見る / メッセージ送信 / 埋め込みリンク / メッセージ履歴を読む / 全ロールにメンション
//   ticket : チャンネルの管理 / ファイルを添付   rr: ロールの管理 / リアクションの追加   channelrole・permsim: ロールの管理
//   secure : メンバーをキック / メンバーをBAN / メンバーをタイムアウト(ハニーポット) / メッセージの管理(違反投稿の削除)
//            スレッドの作成・送信 / ボイスに接続(ロックダウン: botは自分が持っていない権限を、チャンネルの上書きで拒否できない)
const PERMS = [
  1n << 10n, // チャンネルを見る
  1n << 11n, // メッセージを送信
  1n << 14n, // 埋め込みリンク
  1n << 16n, // メッセージ履歴を読む
  1n << 17n, // @everyone・全ロールにメンション
  1n << 4n, // チャンネルの管理
  1n << 15n, // ファイルを添付
  1n << 28n, // ロールの管理
  1n << 6n, // リアクションの追加
  1n << 1n, // メンバーをキック
  1n << 2n, // メンバーをBAN
  1n << 40n, // メンバーをタイムアウト
  1n << 13n, // メッセージの管理
  1n << 35n, // 公開スレッドの作成(ロックダウンで拒否するため、bot自身にも必要)
  1n << 36n, // プライベートスレッドの作成
  1n << 38n, // スレッドでメッセージを送信
  1n << 20n, // ボイスに接続
].reduce((a, b) => a | b, 0n);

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
<p>セキュリティ設定(チケットなど)は <code>/secure panel</code> から行えます（要「管理者」権限）。</p>
</body></html>`;
}

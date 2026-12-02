import { BOARDS } from "./boards.js";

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

export function renderPage({ st, now, notice }) {
  const rows = BOARDS.map((b) => {
    const s = st[b.key];
    let status;
    if (!s) {
      status = "未初期化（次のcronで開始）";
    } else if (s.phase === "cooldown") {
      const at = s.bumpedAt + b.cooldownMs;
      status =
        at > now
          ? `${fmt(at)} に通知予定（あと${Math.ceil((at - now) / 60000)}分）`
          : "まもなく通知";
    } else {
      status = "bump待ち（次のbumpを検知すると2時間のカウント開始）";
    }
    return `<tr><td>${esc(b.name)}</td><td>${esc(status)}</td><td><button name="board" value="${esc(b.key)}">過去から予約</button></td></tr>`;
  }).join("");

  const note = notice ? `<p class="note">${esc(notice).replace(/\n/g, "<br>")}</p>` : "";

  return `<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>bump-notifier</title>
<style>body{font-family:sans-serif;margin:2rem}td,th{padding:.5rem 1rem;border-bottom:1px solid #ccc;text-align:left}.note{background:#eef;padding:.75rem;border-radius:6px}input,button{font-size:1rem;padding:.4rem}</style>
</head><body><h1>次のbump通知予定</h1>${note}
<form method="post" action="/backfill">
<table><tr><th>掲示板</th><th>状態</th><th></th></tr>${rows}</table>
<p><input type="password" name="key" placeholder="合言葉" required>
<button name="board" value="all">全部まとめて過去から予約</button></p>
<p>ボタンは、直近300件のメッセージから最新のbumpを探して、通知を予約します。</p>
</form>
<p>更新: ${fmt(now)}（JST）</p></body></html>`;
}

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
//   ticket : チャンネルの管理 / ファイルを添付   rr: ロールの管理 / リアクションの追加   channelrole・permsim・botgroup: ロールの管理
//   secure : メンバーをキック / メンバーをBAN / メンバーをタイムアウト(ハニーポット) / メッセージの管理(違反投稿の削除) / サーバーの管理(Anti-Join Raid の招待の一時停止)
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
  1n << 7n, // 監査ログを表示(Anti-Nuke)
  1n << 29n, // Webhook の管理(Anti-Nuke の巻き戻しで、作られた Webhook を消す)
  1n << 5n, // サーバーの管理(Anti-Join Raid の招待の一時停止)
].reduce((a, b) => a | b, 0n);

// 案内ページ。サーバーごとの情報は出さない(設定や状態は /bump panel で本人だけに見せる)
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
<li><code>/bump panel</code> を開いて、通知チャンネルとメンションロールを選びます（要「サーバーの管理」権限）</li>
<li>必要なら「過去のbumpを探す」で、過去のbumpから通知を予約します</li>
</ol>
<p>同じパネルで、次の通知予定の確認と停止もできます。</p>
<p>セキュリティ設定(チケットなど)は <code>/secure panel</code> から行えます（要「管理者」権限）。</p>
<p><a href="/terms">利用規約</a> ・ <a href="/privacy">プライバシーポリシー</a></p>
</body></html>`;
}

// ---------- プライバシーポリシー(/privacy)・利用規約(/terms) ----------
// 運営者の連絡先は環境変数 PRIVACY_CONTACT(メールアドレス・URL・Discord のユーザー名など)。リポジトリには書かない。両方のページに載る

// 運営者の連絡先(未設定ならその旨。メールアドレス・URL はリンクにする)
function contactHtml(contact) {
  const c = String(contact ?? "").trim();
  if (!c) return "<strong>(運営者の連絡先が未設定です。運営者は環境変数 <code>PRIVACY_CONTACT</code> を設定してください)</strong>";
  if (/^https?:\/\//.test(c)) return `<a href="${esc(c)}">${esc(c)}</a>`;
  if (/^[^@\s]+@[^@\s]+$/.test(c)) return `<a href="mailto:${esc(c)}">${esc(c)}</a>`;
  return esc(c);
}

// 規約・ポリシーのページの頭(見た目は共通)
const docHead = (title) => `<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>body{font-family:sans-serif;margin:2rem auto;max-width:44rem;padding:0 1rem;line-height:1.8;color:#222}h1{font-size:1.6rem}h2{font-size:1.2rem;margin-top:2rem;border-bottom:1px solid #ddd}code{background:#eee;padding:.1rem .3rem;border-radius:4px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ddd;padding:.4rem .6rem;vertical-align:top;text-align:left}th{background:#f5f5f5;white-space:nowrap}</style>
</head><body>`;

// 機能を変えて、保存するものが変わったら、プライバシーポリシーも直す(施行日も更新する)
const PRIVACY_UPDATED = "2026年12月12日";

export function renderPrivacy({ contact }) {
  return `${docHead("プライバシーポリシー")}
<h1>プライバシーポリシー</h1>
<p>このページは、Discord bot「FFBot」(以下「本bot」)が、利用者の情報をどのように扱うかを説明するものです。本botを導入したサーバーで本botを使うと、このポリシーに同意したものとみなします。</p>

<h2>1. 取得する情報と使いみち</h2>
<table>
<tr><th>機能</th><th>保存する情報</th><th>使いみち</th></tr>
<tr><td>すべて</td><td>サーバーID、チャンネルID、ロールID、各機能の設定</td><td>機能を動かすため</td></tr>
<tr><td>bump通知</td><td>サーバーごとの最後のbumpの時刻。掲示板botのメッセージは判定に使うだけで保存しない</td><td>2時間後に通知するため</td></tr>
<tr><td>リアクションロール</td><td>メッセージID・絵文字・ロールの割り当て</td><td>リアクションでロールを付け外しするため</td></tr>
<tr><td>投票</td><td>投票の質問・選択肢・設定、作成した人のユーザーID、投票した人のユーザーIDと選んだ選択肢(締め切りから30日で消える)</td><td>票を数え、1人が選べる数を守り、結果を表示するため</td></tr>
<tr><td>チケット</td><td>開いているチケットのチャンネルIDとユーザーID、作成の間隔の記録(設定した時間で消える)。チケットを閉じるとき、チャンネルの会話をテキストファイルにして、サーバーのログチャンネルに送る(本botは保存しない)</td><td>チケットの管理と記録のため</td></tr>
<tr><td>警告</td><td>警告されたユーザーID、警告した人のID、理由、点数、対象メッセージのリンク、日時、取り消しの記録。異議申し立ての状態</td><td>警告レベルの計算・自動処分・異議申し立てのため</td></tr>
<tr><td>ロックダウン</td><td>ロック前のチャンネルの権限、開始した人のIDと理由</td><td>解除のときに元に戻すため</td></tr>
<tr><td>ハニーポット・Botグループ</td><td>捕まえた数、Botロールを付けたbotのID。投稿の本文は受け取らない</td><td>表示と、同じ処理を繰り返さないため</td></tr>
<tr><td>Web認証(サブ垢対策)</td><td>下の「2」を参照</td><td>同じ人の別アカウントを見つけるため</td></tr>
<tr><td>荒らし対策</td><td>下の「3」を参照。保存はしない</td><td>連投・スパム・宣伝などを見つけて処罰するため</td></tr>
<tr><td>Join Gate・Anti-Join Raid</td><td>下の「5」を参照。参加者の情報は保存しない</td><td>条件に当てはまる参加や、大量参加(レイド)を見つけるため</td></tr>
</table>
<p>本botの動作記録(ログ)に、サーバーID・ユーザーIDなどが一時的に残ることがあります。</p>

<h2>2. Web認証(サブ垢対策)で扱う情報</h2>
<p>サーバーが認証の方式に「Web認証」を選んでいる場合、認証のページで次の情報を確認します。</p>
<ul>
<li>端末・ブラウザに保存するランダムなID(ブラウザの localStorage と Cookie に保存します)</li>
<li>ブラウザの特徴(画面の大きさ・タイムゾーン・言語・描画の特徴など)から作った値</li>
<li>IPアドレスと、接続元のネットワークの種類(Tor・VPN・データセンターかどうか)</li>
<li>ブラウザのタイムゾーン(IPアドレスから推定した地域のタイムゾーンと比べ、時差が違う場合はそのことを、両方のタイムゾーン名とともにサーバーの管理者に知らせます。保存はしません)</li>
</ul>
<p>これらは<strong>そのままでは保存しません</strong>。サーバーごとに別の値になる、元に戻せない値(ハッシュ)にしてから保存し、<strong>180日で消去</strong>します。値はサーバーごとに異なるため、別のサーバーでの記録とは結びつきません。<br>
すでに認証した別のアカウントと一致した場合は、そのサーバーの管理者に、一致したアカウントと一致した情報の種類(IPアドレスそのものではありません)を知らせ、認証を保留することがあります。</p>

<h2>3. 荒らし対策で扱う情報</h2>
<p>サーバーが荒らし対策をオンにしている場合、そのサーバーの投稿(本文・メンション・添付ファイルの数・投稿の時刻など)を受け取り、連投・同じ内容の繰り返し・宣伝・不審なリンクなどの判定に使います。</p>
<ul>
<li>判定は中継サーバー(Render)の<strong>メモリ上だけ</strong>で行い、<strong>保存しません</strong>。同じ内容の判定のため、直近の投稿の本文(整えたもの・300文字まで)と投稿のIDを短い間メモリに持ちますが、発言がなくなってから10分ほどで消え、中継サーバーの再起動でも消えます。</li>
<li>判定の点数(Heat)が設定した値を超えた場合は、そのサーバーの管理者が設定したログチャンネルに、ユーザー・点数とその内訳(本文そのものではありません)を送り、処罰と直近の投稿の削除を行います。</li>
</ul>

<h2>4. Anti-Nuke で扱う情報</h2>
<p>サーバーが Anti-Nuke をオンにしている場合、そのサーバーの監査ログの内容(誰が・いつ・何を変えたか)を受け取り、チャンネル・ロールの大量削除や大量BANなどの不審な管理操作の判定に使います。</p>
<ul>
<li>ふだんの判定は中継サーバー(Render)の<strong>メモリ上だけ</strong>で行い、<strong>保存しません</strong>(削除されたチャンネル・ロールの内容も、1分ほどメモリに持つだけです)。</li>
<li>設定した件数を超えた場合に限り、その操作をしたユーザーのID、操作の内容(監査ログの変更の内容、削除されたチャンネル・ロールの名前・設定・権限、BAN・キックされたユーザーのIDなど)を保存し、そのサーバーのログチャンネルとオーナーへのDMで知らせます。保存した記録は<strong>30日で自動的に消去</strong>します。</li>
<li>不審な操作をしたユーザーを隔離した場合は、元に戻すため、そのユーザーのIDと外したロールを、隔離を解くまで保存します(解くと消去します)。</li>
</ul>

<h2>5. Join Gate・Anti-Join Raid で扱う情報</h2>
<p>サーバーが Join Gate または Anti-Join Raid をオンにしている場合、そのサーバーに参加したアカウントの情報(ユーザーID・ユーザー名・表示名・プロフィール画像の有無・アカウントの作成日時・入り直しかどうか)を受け取り、設定した条件に当てはまるかと、短い間の大量参加(レイド)の判定に使います。</p>
<ul>
<li>判定は中継サーバー(Render)の<strong>メモリ上だけ</strong>で行い、<strong>保存しません</strong>。大量参加の判定のため、直近1分ほどの参加者のID・名前を整えたもの・作成日時と、ふだんとの比較のため1分ごとの参加の人数(誰が参加したかは含みません)を6時間ぶんメモリに持ちますが、中継サーバーの再起動で消えます。</li>
<li>条件に当てはまった場合や大量参加と判定した場合は、そのサーバーの管理者が設定したログチャンネルに、ユーザー・当てはまった条件・作成からの日数を送ります。大量参加の対応中であることと、その期限・ログのメッセージの場所は一時的に保存しますが、参加者の情報は保存しません(対応の期限で消えます)。</li>
</ul>

<h2>6. 第三者への提供</h2>
<p>取得した情報を販売したり、広告に使ったりはしません。法令に基づく場合を除き、第三者に提供しません。<br>
ただし、本botの動作のため、次のサービスを利用しています(情報はこれらのサービス上で処理・保存されます)。</p>
<ul>
<li>Cloudflare(本botのプログラムの実行と、データの保存)</li>
<li>Render(Discord からのイベントを受け取る中継。荒らし対策・Anti-Nuke・Join Gate・Anti-Join Raid の判定もここで行います。イベントはメモリ上で処理するだけで保存しません)</li>
<li>Discord(本botが送るメッセージ・ログは、各サーバーのチャンネルに Discord が保存します)</li>
</ul>
<p>また、警告・認証・ハニーポット・荒らし対策・Anti-Nuke・Join Gate・Anti-Join Raid などの記録は、そのサーバーの管理者が設定したログチャンネルに送られ、そのサーバーの管理者が見られます。</p>

<h2>7. 保存期間と削除</h2>
<ul>
<li>Web認証の記録は180日で、Anti-Nuke の記録と投票(票を含む)は30日(投票は締め切りから)で自動的に消去します(Anti-Nuke の隔離の記録は、隔離を解いたときに消去します)。</li>
<li>チケットの作成の間隔の記録など、一時的なものは数分〜数日で自動的に消えます。</li>
<li>そのほかの設定・記録(警告など)は、サーバーの管理者がパネルで消すか、運営者が削除するまで残ります。本botをサーバーから外しても、自動では消えません。</li>
</ul>
<p>自分に関する記録の削除を希望する場合は、下の連絡先までご連絡ください。サーバーの記録の削除は、そのサーバーの管理者からも依頼できます。</p>

<h2>8. お問い合わせ</h2>
<p>運営者の連絡先: ${contactHtml(contact)}</p>

<h2>9. このポリシーの変更</h2>
<p>このポリシーは、機能の変更などに合わせて変えることがあります。変えたときは、このページで知らせます。</p>
<p>施行日: ${PRIVACY_UPDATED}</p>
<p><a href="/terms">利用規約</a> ・ <a href="/">トップページに戻る</a></p>
</body></html>`;
}

// 利用規約を変えたら、施行日も更新する
const TERMS_UPDATED = "2026年12月10日";

export function renderTerms({ contact }) {
  return `${docHead("利用規約")}
<h1>利用規約</h1>
<p>この利用規約(以下「本規約」)は、Discord bot「FFBot」(以下「本bot」)の利用条件を定めるものです。</p>

<h2>第1条(適用)</h2>
<p>本規約は、本botをサーバーに導入する管理者と、本botを導入したサーバーで本botを利用するすべての方(以下「利用者」)に適用されます。本botを導入または利用した時点で、本規約に同意したものとみなします。</p>

<h2>第2条(利用の条件)</h2>
<p>利用者は、<a href="https://discord.com/terms">Discord の利用規約</a>と<a href="https://discord.com/guidelines">コミュニティガイドライン</a>を守って、本botを利用するものとします。</p>

<h2>第3条(サーバー管理者の責任)</h2>
<ol>
<li>警告・タイムアウト・キック・BAN などの処分、認証の承認・拒否、ロックダウン、権限の変更など、本botを使って行う操作と、その設定による自動の処理の判断と結果は、それを設定・操作したサーバーの管理者の責任とします。</li>
<li>本botは管理を補助するための道具です。サブアカウントの判定、VPN の判定、荒らし対策の判定(連投・宣伝・不審なリンクなど)、Anti-Nuke の判定(不審な管理操作)、Join Gate・Anti-Join Raid の判定(参加者の条件・大量参加)、bump の検知などには、誤りや漏れがあることがあります。重要な判断は、管理者自身が確認したうえで行ってください。</li>
</ol>

<h2>第4条(禁止事項)</h2>
<p>利用者は、次のことをしてはいけません。</p>
<ol>
<li>法令、Discord の利用規約・コミュニティガイドラインに反する目的や方法で、本botを使うこと</li>
<li>嫌がらせ、差別、脅迫など、他人を傷つける目的で本botを使うこと</li>
<li>本botや、本botが使うサーバーに過剰な負荷をかけること、攻撃すること</li>
<li>本botの不具合を悪用すること</li>
<li>Web認証などの仕組みを、不正な方法で回避・妨害すること</li>
<li>他人になりすまして本botを使うこと</li>
<li>そのほか、運営者が不適切と判断すること</li>
</ol>

<h2>第5条(サービスの変更・停止)</h2>
<p>運営者は、予告なく、本botの機能を変更し、または本botの提供を中断・終了することがあります。</p>

<h2>第6条(利用の制限)</h2>
<p>運営者は、利用者やサーバーが本規約に反したと判断した場合、事前の通知なく、本botの利用を制限し、または本botをそのサーバーから退出させることがあります。</p>

<h2>第7条(免責)</h2>
<ol>
<li>本botは無料で、現状のまま提供します。運営者は、本botが特定の目的に合うこと、正確であること、不具合がないこと、いつでも使えることを保証しません。</li>
<li>通知の遅れや漏れ、誤った判定、データの消失、本botが使うサービス(Cloudflare・Render・Discord など)の障害などによって利用者に生じた損害について、運営者は、運営者の故意または重大な過失による場合を除き、責任を負いません。</li>
<li>利用者どうし、または利用者と第三者との間で起きたトラブルについて、運営者は責任を負いません。</li>
</ol>

<h2>第8条(個人情報の取り扱い)</h2>
<p>本botでの利用者の情報の取り扱いは、<a href="/privacy">プライバシーポリシー</a>に定めます。</p>

<h2>第9条(規約の変更)</h2>
<p>運営者は、必要に応じて本規約を変更することがあります。変更したときは、このページで知らせます。変更後に本botを利用した場合、変更後の規約に同意したものとみなします。</p>

<h2>第10条(準拠法)</h2>
<p>本規約は、日本法に従って解釈されます。</p>

<h2>第11条(お問い合わせ)</h2>
<p>運営者の連絡先: ${contactHtml(contact)}</p>

<p>施行日: ${TERMS_UPDATED}</p>
<p><a href="/privacy">プライバシーポリシー</a> ・ <a href="/">トップページに戻る</a></p>
</body></html>`;
}

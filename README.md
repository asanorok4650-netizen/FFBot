# FFBot (bump-notifier)

ディス速・DCafe・DISBOARD のbumpを検知して、2時間後に通知するDiscord bot。Cloudflare Worker(cron毎分 + KV)で動く。複数サーバーに導入できる。チケット機能も付いている。

## コマンド(要「サーバーの管理」権限)

### /bump カテゴリ

- `/bump setup channel role` 通知チャンネルとメンションロールを設定(roleは省略可)
- `/bump status` 現在の設定と次の通知予定
- `/bump disable` 停止して設定を削除
- `/bump backfill [board]` 過去のbumpを探して通知を予約

### /ticket カテゴリ

- `/ticket config [category] [log] [staff] [cooldown] [max_open] [file]` 設定(何も指定しないと現在の設定を表示)
  - `log` ログチャンネル(**必須**。閉じたときに会話ログをtxtで送ってからチャンネルを削除する)
  - `staff` 対応ロール / `cooldown` クールタイム(分) / `max_open` 同時に開ける数 / `file` 画像添付欄
- `/ticket edit target` パネル(タイトル・説明・色・ボタン・画像)や、起票フォーム・チケット内の文面を編集
- `/ticket panel channel` チケット作成パネルを送信

botには「チャンネルの管理」「チャンネルを見る」「メッセージを送信」「埋め込みリンク」「ファイルを添付」「メッセージ履歴を読む」権限が必要(管理者権限なら不要)。

### /rr カテゴリ(リアクションロール)

- `/rr dashboard` ダッシュボードを開く。設定はすべてダッシュボードのメニュー・ボタン・入力欄で行う
  - メッセージ(リンクまたはこのチャンネルのメッセージID)を登録し、絵文字ごとに「付与するロール」「外すロール」を割り当てる(それぞれ最大10、1メッセージに絵文字20種類まで)
  - 保存するとbotがそのメッセージにリアクションを付ける。絵文字の削除・メッセージの割り当ての全削除もダッシュボードから
  - 排他ロールグループ: 同じグループのロールはリアクションで1つだけ持てる(最後に取ったものが残り、以前のものは外れる。手動や他のbotでの付与には効かない)

リアクションの検知には Gateway(`gateway/`、Render)が必要。botには「ロールの管理」「チャンネルを見る」「メッセージ履歴を読む」「リアクションの追加」権限が必要で、botのロールを付与するロールより上に置く。

### /channelrole カテゴリ(要「チャンネルの管理」+「ロールの管理」)

- `/channelrole panel` ダッシュボードを開き、チャンネル(最大10)・ロール(最大5)・モードを選んで「適用」(一度に20件まで)。「現在の設定を確認」で今の上書きを表示
  - `allow` 見られる・送信できる(ボイスは接続・発言)
  - `read-only` 見られるが送信・スレッド作成はできない(ボイスは接続できるが発言不可)
  - `deny` 見えない(ボイスは接続も不可)
  - `reset` このコマンドで変える権限を、サーバー全体の設定に戻す

実体はチャンネルの「権限の上書き」で、このコマンドが扱う権限以外のビットは変えない。

### /gateway カテゴリ

- `/gateway check` Worker と Gateway(Render)の設定・接続を確認する(結果は実行した人にだけ見える)
  - `GATEWAY_SECRET` / `GATEWAY_HEALTH_URL` が設定されているか
  - Worker → Render の応答時間、Discord Gateway への接続状態・ping・稼働時間
  - Render → Worker の疎通(シークレットが一致しているか)
  - Render がスリープから復帰した直後は、応答に時間がかかることがある(数分後にもう一度実行)

### /permsim カテゴリ(要「チャンネルの管理」+「ロールの管理」)

特定のロール・メンバーから、チャンネルがどう見えるか・どんな操作ができるかを埋め込みで表示する(設定は変えない。結果は実行した人にだけ見える)。

- `/permsim target [channel]` `target` にロールかメンバーを指定
  - ロール: @everyone + そのロールだけを持つメンバーとして計算
  - メンバー: 実際のロール・メンバー個別の上書き・管理者権限・オーナーを反映
- `channel` 省略時はサーバー全体の一覧(カテゴリ別、🟢見る＋送信 / 🟡見るだけ / 🔴見えない と 🧵📎📢📹🛠️ の操作アイコン、ページ送りあり)
- `channel` 指定時、または一覧のメニューでチャンネルを選ぶと、そのチャンネルの操作ごとの ✅/❌ と、効いている権限の上書きを表示
- パネルのメニューで、対象のロール・メンバーを切り替えられる(表示中の画面のまま計算し直す)
- パネルからテンプレート(allow / read-only / deny / reset。`/channelrole` と同じ中身)を、選んだチャンネル・カテゴリ(最大10)にまとめて適用できる
  - 適用先は選択中のロール(ロールの上書き)またはメンバー(メンバー個別の上書き)
  - カテゴリを選ぶと、カテゴリと同期中のチャンネルにも反映する(Discordのアプリでカテゴリを編集したときと同じ)。同期していないチャンネルは変えない
  - 同期中のチャンネルを含めて一度に15件まで。適用後は一覧・詳細を新しい権限で計算し直して表示

## ファイル構成

```
worker.js                 振り分けだけ(コマンド名・custom_id の先頭で機能を選ぶ)
lib/                      共通部品(Discord API・署名検証・コマンドの共通設定・案内ページ)
features/
  index.js                機能の一覧(新しい機能はここに1行足す)
  bump/                   /bump(入口 index.js、コマンド定義 command.js、検知・通知 notify.js、KV store.js、掲示板 boards.js)
  ticket/                 /ticket(入口 index.js、コマンド定義 command.js)
  permsim/                /permsim(入口 index.js、コマンド定義 command.js、権限の計算 core.js)
  rr/                     /rr(入口 index.js、コマンド定義 command.js、リアクション処理 realtime.js、D1 store.js、絵文字 emoji.js)
  channelrole/            /channelrole(入口 index.js、コマンド定義 command.js、権限の上書き core.js、D1 store.js)
  gateway/                /gateway(接続確認)と、Gatewayからのイベントの受け口
gateway/                  Render で常駐する Discord Gateway の中継(gateway/README.md)
scripts/register-commands.mjs   各機能の command を集めて登録
```

新しい機能を作るときは `features/<名前>/` に `command` / `handleCommand`(必要なら `prefix` / `handleComponent` / `scheduled`)を export して、`features/index.js` に足す。

## 環境変数(Cloudflare ダッシュボード)

- `DISCORD_TOKEN` (シークレット) botトークン
- `DISCORD_PUBLIC_KEY` アプリの Public Key(署名検証用)
- `DISCORD_APP_ID` アプリの Application ID(招待リンク用)
- `SUBREQUEST_BUDGET` 任意。1回のcronで使うサブリクエスト数の上限(無料枠は既定の35、有料プランなら900など)
- `POLL_EVERY_MIN` 任意。cronでチャンネルのメッセージを取得してbumpを探す間隔(分、既定10)。Gatewayの取りこぼし対策の予備なので、Gatewayを使わない場合は 1 にする
- `GATEWAY_SECRET` (シークレット) / `GATEWAY_HEALTH_URL` Gateway(Render)を使うときに設定(gateway/README.md)

## デプロイ手順

1. 上の環境変数を設定してデプロイ
2. Discord Developer Portal の Interactions Endpoint URL に `https://<worker>/interactions` を登録
3. `DISCORD_TOKEN=... DISCORD_APP_ID=... npm run register` でコマンドを登録(コマンドを変えたときだけ)
4. Worker のトップページ(`/`)にある招待リンクでサーバーに追加して、`/bump setup` を実行

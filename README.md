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

## 環境変数(Cloudflare ダッシュボード)

- `DISCORD_TOKEN` (シークレット) botトークン
- `DISCORD_PUBLIC_KEY` アプリの Public Key(署名検証用)
- `DISCORD_APP_ID` アプリの Application ID(招待リンク用)
- `SUBREQUEST_BUDGET` 任意。1回のcronで使うサブリクエスト数の上限(無料枠は既定の35、有料プランなら900など)

## デプロイ手順

1. 上の環境変数を設定してデプロイ
2. Discord Developer Portal の Interactions Endpoint URL に `https://<worker>/interactions` を登録
3. `DISCORD_TOKEN=... DISCORD_APP_ID=... npm run register` でコマンドを登録(コマンドを変えたときだけ)
4. Worker のトップページ(`/`)にある招待リンクでサーバーに追加して、`/bump setup` を実行

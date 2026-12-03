# FFBot (bump-notifier)

ディス速・DCafe・DISBOARD のbumpを検知して、2時間後に通知するDiscord bot。Cloudflare Worker(cron毎分 + KV)で動く。複数サーバーに導入できる。

## コマンド(要「サーバーの管理」権限)

### /bump カテゴリ

- `/bump setup channel role` 通知チャンネルとメンションロールを設定(roleは省略可)
- `/bump status` 現在の設定と次の通知予定
- `/bump disable` 停止して設定を削除
- `/bump backfill [board]` 過去のbumpを探して通知を予約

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

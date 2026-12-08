# gateway/ (Render用)

Discord Gatewayに常時接続し、イベントをWorkerへ転送するだけのプロセスです。
判断・保存・メッセージ送信は、これまでどおりWorker + D1が行います。

## Renderの設定

| 項目 | 値 |
|---|---|
| Service Type | Web Service (Free) |
| Root Directory | **空のまま**(`features/bump/boards.js`を共有するため) |
| Build Command | `npm install --prefix gateway` |
| Start Command | `node gateway/index.js` |

環境変数(Render側):

- `DISCORD_TOKEN` … FFBotと同じBotトークン(**リポジトリには絶対に書かない**)
- `WORKER_URL` … `https://<worker名>.<アカウント>.workers.dev`(末尾スラッシュなし)
- `GATEWAY_SECRET` … 長いランダム文字列(Worker側と同じ値)
- `ENABLE_MESSAGE_CONTENT` … `1`(②のbump検知から必要。Developer PortalでMessage Content Intentを有効にしてから)
- `ENABLE_GUILD_MEMBERS` … `1`(`/secure panel` の認証で、参加時の未認証ロールに必要。Botグループで権限なしのbotもすぐ拾うときにも使う。Developer Portal の Bot → Privileged Gateway Intents で **Server Members Intent** を有効にしてから。有効にしないまま設定すると接続できない)

## Worker側の設定

```
npx wrangler secret put GATEWAY_SECRET        # Renderと同じ値
npx wrangler secret put GATEWAY_HEALTH_URL    # https://<renderのURL>/health
```

`GATEWAY_HEALTH_URL`を設定すると、WorkerのCronが5分ごとにpingしてRenderのスリープを防ぎます。

## 動作確認

1. `https://<renderのURL>/health` を開いて `{"ok":true,"ready":true,...}` が出ること
2. 掲示板bot(/up や /bump)を使い、Workerのログ(`wrangler tail`)に `/internal/gateway` へのリクエストが来て、感謝メッセージがすぐ送られること
3. Discordで `/gateway check` を実行して、すべて ✅ になること

## 今後

- ③ 活動カウント: `index.js` のrawハンドラに追加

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
- `ENABLE_MESSAGE_CONTENT` … `1`(②のbump検知から必要。`/secure panel` の荒らし対策で、本文を見る判定(同じ内容・広告・リンク・ブラックリスト)にも必要。Developer PortalでMessage Content Intentを有効にしてから。bot が100サーバーを超えると Discord の審査が必要)
- `ENABLE_GUILD_MEMBERS` … `1`(`/secure panel` の認証で、参加時の未認証ロールに必要。Botグループで権限なしのbotもすぐ拾うとき、Join Gate・Anti-Join Raid にも使う。Developer Portal の Bot → Privileged Gateway Intents で **Server Members Intent** を有効にしてから。有効にしないまま設定すると接続できない)

## Worker側の設定

```
npx wrangler secret put GATEWAY_SECRET        # Renderと同じ値
npx wrangler secret put GATEWAY_HEALTH_URL    # https://<renderのURL>/health
```

`GATEWAY_HEALTH_URL`を設定すると、WorkerのCronが5分ごとにpingしてRenderのスリープを防ぎます。

## デプロイ(毎日 午前3時ごろ)

デプロイのたびに Discord Gateway へ接続し直すので、Render の共有IPがレート制限(429)を受けていると、しばらく接続できず全機能が止まることがあります。
影響を小さくするため、Gateway は GitHub Actions(`.github/workflows/deploy-gateway.yml`)で **毎日 午前3時ごろ(日本時間 2:47)** にまとめてデプロイします。

- 前回のデプロイから Gateway に関係するファイル(`gateway/`、`features/bump/boards.js`、`lib/discord.js`、`features/heat/score.js`、`features/antinuke/rules.js`、`features/joingate/rules.js`、`features/roleguard/rules.js`。`gateway/` の `.md` は除く)が変わったときだけデプロイする(変わっていなければ何もしない)
- どこまでデプロイしたかは、タグ `gateway-deployed` で覚える
- GitHub の定期実行が遅れて **日本時間 2時〜6時の外** で動いたときは、昼間に接続し直さないようデプロイせず、翌日に回す(手動実行は時刻に関係なくデプロイする)
- 急ぐとき(Gateway とWorkerを同時に変える修正など)は、Actions タブ → **Deploy Gateway (Render)** → Run workflow ですぐデプロイできる(`force` で変更がなくてもデプロイ)
- Worker(Cloudflare)は、これまでどおりマージごとに自動デプロイする(Discord に接続し直さないので 429 とは関係ない)。そのため、マージから翌日のデプロイまでは Worker だけが新しい。Worker は古い Gateway からのイベントもそのまま受けられるようにしておく

初回の設定:

1. Render: サービスの Settings で **Auto-Deploy をオフ** にする
2. Render: 同じ Settings の **Deploy Hook** の URL をコピーする(知っている人なら誰でもデプロイを起こせるので、リポジトリには書かない)
3. GitHub: リポジトリの Settings → Secrets and variables → Actions に、`RENDER_DEPLOY_HOOK_URL` という名前でその URL を登録する

GitHub の定期実行は、混雑で数分〜数十分遅れることがあります。また公開リポジトリでは、60日間リポジトリに動きがないと定期実行が止まります(Actions タブから再開できます)。

## 動作確認

1. `https://<renderのURL>/health` を開いて `{"ok":true,"ready":true,...}` が出ること
2. 掲示板bot(/up や /bump)を使い、Workerのログ(`wrangler tail`)に `/internal/gateway` へのリクエストが来て、感謝メッセージがすぐ送られること
3. Discordで `/gateway check` を実行して、すべて ✅ になること

## 今後

- ③ 活動カウント: `index.js` のrawハンドラに追加

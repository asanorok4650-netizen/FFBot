// FFBot Gateway: Renderで常駐し、Discord Gatewayで受けたイベントをWorkerへ転送するだけのプロセス。
// 判断・保存・メッセージ送信はすべてWorker(+D1)側。ここは「届ける」ことに専念する。
//
// 起動: node gateway/index.js (リポジトリのルートから)
import http from "node:http";
import { Client, GatewayIntentBits, Options } from "discord.js";
import { BOARDS } from "../features/bump/boards.js"; // bump botのIDはWorker側と共通

const {
  DISCORD_TOKEN,
  WORKER_URL, // 例: https://ffbot.<account>.workers.dev (末尾スラッシュなし)
  GATEWAY_SECRET, // Worker側の GATEWAY_SECRET と同じ値
  ENABLE_MESSAGE_CONTENT, // "1" でMESSAGE_CONTENT特権インテントを要求する(②のbump検知で必要)
  PORT = "10000",
} = process.env;

for (const [k, v] of Object.entries({ DISCORD_TOKEN, WORKER_URL, GATEWAY_SECRET })) {
  if (!v) {
    console.error(`環境変数 ${k} が未設定です`);
    process.exit(1);
  }
}

const WATCH_BOT_IDS = new Set(BOARDS.map((b) => b.botId));

const intents = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages];
if (ENABLE_MESSAGE_CONTENT === "1") intents.push(GatewayIntentBits.MessageContent);

const client = new Client({
  intents,
  // メッセージ等はキャッシュしない(無料枠のメモリ節約)。必要な情報はrawパケットから直接取る
  makeCache: Options.cacheWithLimits({
    MessageManager: 0,
    PresenceManager: 0,
    ReactionManager: 0,
    GuildMemberManager: 0,
  }),
});

// ---- Workerへの転送(失敗しても再試行。それでも駄目ならWorker側のcronが拾う) ----
async function send(event) {
  const delays = [0, 500, 1500];
  for (const wait of delays) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    try {
      const res = await fetch(`${WORKER_URL}/internal/gateway`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${GATEWAY_SECRET}` },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) return;
      console.error(`Worker応答 ${res.status} (${event.type} ${event.message_id})`);
    } catch (e) {
      console.error(`Worker送信失敗 (${event.type} ${event.message_id}):`, e.message);
    }
  }
}

// ---- ① 掲示板botのメッセージ(作成・編集)だけ転送する ----
// rawパケットを使うので、キャッシュやパーシャルの扱いに左右されない
client.on("raw", (p) => {
  if (p.t !== "MESSAGE_CREATE" && p.t !== "MESSAGE_UPDATE") return;
  const d = p.d;
  if (!d?.guild_id || !WATCH_BOT_IDS.has(d.author?.id)) return;
  send({
    type: p.t,
    guild_id: d.guild_id,
    channel_id: d.channel_id,
    message_id: d.id,
    author_id: d.author.id,
    interaction_user_id: d.interaction_metadata?.user?.id ?? d.interaction?.user?.id ?? null,
    // Workerの textOf() と同じで、content / embeds / components(Components V2を含む)をすべて渡す
    content: d.content ?? "",
    embeds: d.embeds ?? [],
    components: d.components ?? [],
    timestamp: d.timestamp,
  });
  // ③の活動カウントは、ここに追加する(本文は読まず、サーバーID・ユーザーIDだけを数える)
});

client.once("clientReady", (c) => console.log(`Gateway接続: ${c.user.tag} / ${c.guilds.cache.size} servers`));
client.on("shardDisconnect", (e, id) => console.warn(`shard ${id} 切断 code=${e.code}`));
client.on("error", (e) => console.error("client error:", e));

// ---- /health: Cloudflare Cronからのpingでスリープを防ぐ。状態確認にも使う ----
// /health?deep=1 は、Render → Worker(シークレット認証)も試して結果を返す(/gateway check コマンド用)
let lastDeep = { at: 0, result: null };
async function pingWorker() {
  if (lastDeep.result && Date.now() - lastDeep.at < 5000) return lastDeep.result; // 連打対策
  const t = Date.now();
  let result;
  try {
    const res = await fetch(`${WORKER_URL}/internal/gateway`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${GATEWAY_SECRET}` },
      body: JSON.stringify({ type: "PING" }),
      signal: AbortSignal.timeout(8000),
    });
    result = { ok: res.ok, status: res.status, ms: Date.now() - t };
  } catch (e) {
    result = { ok: false, error: e.name === "TimeoutError" ? "応答なし(タイムアウト)" : e.message, ms: Date.now() - t };
  }
  lastDeep = { at: Date.now(), result };
  return result;
}

http
  .createServer(async (req, res) => {
    const u = new URL(req.url, "http://localhost");
    if (u.pathname === "/health") {
      const body = { ok: true, ready: client.isReady(), uptimeSec: Math.round(process.uptime()), wsPing: client.ws.ping };
      if (u.searchParams.get("deep") === "1") body.worker = await pingWorker();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
      return;
    }
    res.writeHead(404).end();
  })
  .listen(Number(PORT), () => console.log(`listening :${PORT}`));

// ---- 見張り: 接続できない状態が3分続いたら終了して、Renderに再起動してもらう ----
let notReady = 0;
setInterval(() => {
  notReady = client.isReady() ? 0 : notReady + 1;
  if (notReady >= 3) {
    console.error("Gateway未接続が続いたので再起動します");
    process.exit(1);
  }
}, 60_000);

process.on("unhandledRejection", (e) => console.error("unhandledRejection:", e));
process.on("SIGTERM", async () => {
  await client.destroy();
  process.exit(0);
});

client.login(DISCORD_TOKEN).catch((e) => {
  console.error("ログイン失敗:", e.message);
  process.exit(1);
});

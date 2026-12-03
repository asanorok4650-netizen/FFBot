// /gateway カテゴリ: Worker ↔ Render(Gateway) の設定・接続の確認(/gateway check)
import { json, reply, canManage } from "../../lib/interactions.js";

export { command } from "./command.js";

export async function handleCommand(i, env, ctx) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  if (!canManage(i)) return reply("このコマンドには「サーバーの管理」権限が必要です。");

  // Renderがスリープ中だと起動に時間がかかるので、先に「考え中」を返して、あとから本文を書き換える
  ctx.waitUntil(
    (async () => {
      let msg;
      try {
        msg = await check(env);
      } catch (e) {
        msg = `確認中にエラーが発生しました（${e.message}）`;
      }
      await fetch(`https://discord.com/api/v10/webhooks/${i.application_id}/${i.token}/messages/@original`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: msg.slice(0, 1900), allowed_mentions: { parse: [] } }),
      });
    })()
  );
  return json({ type: 5, data: { flags: 64 } });
}

const uptime = (s) => (s >= 3600 ? `${Math.floor(s / 3600)}時間${Math.floor((s % 3600) / 60)}分` : `${Math.floor(s / 60)}分`);

async function check(env) {
  const ok = "✅";
  const ng = "❌";
  const lines = [];

  lines.push(`GATEWAY_SECRET: ${env.GATEWAY_SECRET ? `設定済み ${ok}` : `未設定 ${ng}（wrangler secret put GATEWAY_SECRET）`}`);
  if (!env.GATEWAY_HEALTH_URL) {
    lines.push(`GATEWAY_HEALTH_URL: 未設定 ${ng}（wrangler secret put GATEWAY_HEALTH_URL）`);
    return lines.join("\n");
  }
  lines.push(`GATEWAY_HEALTH_URL: 設定済み ${ok}`);

  // Worker → Render(と、deep=1 による Render → Worker)をまとめて確認する
  const url = new URL(env.GATEWAY_HEALTH_URL);
  url.searchParams.set("deep", "1");
  const t = Date.now();
  try {
    // waitUntilはレスポンス後約30秒で打ち切られるので、25秒で諸める
    const r = await fetch(url, { signal: AbortSignal.timeout(25_000) });
    const ms = Date.now() - t;
    if (!r.ok) {
      lines.push(`Worker → Render: ${ng} HTTP ${r.status}（URLが正しいか、末尾が /health か確認）`);
      return lines.join("\n");
    }
    const h = await r.json();
    lines.push(`Worker → Render: ${ok} ${ms}ms`);
    lines.push(`Discord Gateway: ${h.ready ? `接続中 ${ok}` : `未接続 ${ng}（RenderのログとDISCORD_TOKENを確認）`} / ping ${h.wsPing}ms / 稼働 ${uptime(h.uptimeSec)}`);
    const w = h.worker;
    if (w?.ok) {
      lines.push(`Render → Worker: ${ok} ${w.ms}ms（シークレット一致）`);
    } else {
      const why = w?.status === 401 ? "401: GATEWAY_SECRETがRenderとWorkerで一致していません" : w?.status ? `HTTP ${w.status}` : (w?.error ?? "不明");
      lines.push(`Render → Worker: ${ng} ${why}（WORKER_URLとGATEWAY_SECRETを確認）`);
    }
    if (ms > 15_000) lines.push("※ Renderがスリープから復帰したようです。毎分Cronのpingが効いているか、数分後にもう一度実行して確認してください。");
  } catch (e) {
    const why = e.name === "TimeoutError" ? "25秒以内に応答がありません。Renderがスリープ中かもしれません（起動中の可能性あり、1〜2分後にもう一度）" : e.message;
    lines.push(`Worker → Render: ${ng} ${why}`);
  }
  return lines.join("\n");
}

// bump通知Worker: cron毎分1本で、設定済みの全サーバー・複数の掲示板botをまとめて処理する
import { runCron } from "./notify.js";
import { handleCommand } from "./commands.js";
import { handleTicketCommand, handleTicketInteraction } from "./ticket.js";
import { verifySignature, json, reply } from "./interactions.js";
import { renderLanding } from "./page.js";

export default {
  async scheduled(_, env) {
    await runCron(env);
  },

  async fetch(req, env, ctx) {
    const url = new URL(req.url);

    // Discord Interactions Endpoint URL には https://<worker>/interactions を登録する
    if (req.method === "POST" && url.pathname === "/interactions") {
      const body = await req.text();
      if (!(await verifySignature(req, body, env.DISCORD_PUBLIC_KEY))) {
        return new Response("invalid request signature", { status: 401 });
      }
      const i = JSON.parse(body);
      if (i.type === 1) return json({ type: 1 }); // PING
      // 2 = スラッシュコマンド / 3 = ボタン・メニュー / 5 = モーダル送信
      if (i.type === 2 || i.type === 3 || i.type === 5) {
        try {
          if (i.type === 2) {
            return i.data.name === "ticket" ? await handleTicketCommand(i, env, ctx) : await handleCommand(i, env, ctx);
          }
          return await handleTicketInteraction(i, env, ctx);
        } catch (e) {
          console.error(e);
          return reply(`エラーが発生しました（${e.message}）`);
        }
      }
      return new Response("unsupported", { status: 400 });
    }

    // それ以外は、サーバーの情報を含まない案内ページ(招待リンク付き)
    return new Response(renderLanding({ appId: env.DISCORD_APP_ID }), {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  },
};

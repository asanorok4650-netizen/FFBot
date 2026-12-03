// FFBot Worker: cron毎分1本 + Discord Interactions。機能は features/ にあり、ここは振り分けだけをする
import { features } from "./features/index.js";
import { verifySignature, json, reply } from "./lib/interactions.js";
import { renderLanding } from "./lib/page.js";

const byCommand = (name) => features.find((f) => f.command.name === name);
const byCustomId = (id) => features.find((f) => f.prefix && id.startsWith(f.prefix));

export default {
  async scheduled(_, env) {
    for (const f of features) await f.scheduled?.(env);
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
            const f = byCommand(i.data.name);
            return f ? await f.handleCommand(i, env, ctx) : reply("未対応のコマンドです。");
          }
          const f = byCustomId(i.data.custom_id ?? "");
          return f?.handleComponent ? await f.handleComponent(i, env, ctx) : reply("未対応の操作です。");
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

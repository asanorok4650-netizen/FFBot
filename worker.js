// FFBot Worker: cron毎分1本 + Discord Interactions + Gateway(Render)からのイベント受け口。機能は features/ にあり、ここは振り分けだけをする
import { features } from "./features/index.js";
import { verifySignature, json, reply } from "./lib/interactions.js";
import { renderLanding, renderPrivacy, renderTerms } from "./lib/page.js";
import { handleWeb } from "./features/verify/web.js";

const byCommand = (name) => features.find((f) => f.command?.name === name || f.commands?.some((c) => c.name === name));
const byCustomId = (id) => features.find((f) => f.prefix && id.startsWith(f.prefix));

// Gateway(Render)からのリクエストか(共有シークレットで認証する)
const fromGateway = (req, env) => Boolean(env.GATEWAY_SECRET) && req.headers.get("authorization") === `Bearer ${env.GATEWAY_SECRET}`;

export default {
  async scheduled(event, env, ctx) {
    // Render無料枠のスリープ防止: 5分ごとにGatewayの /health を叩く
    if (env.GATEWAY_HEALTH_URL && new Date(event.scheduledTime).getUTCMinutes() % 5 === 0) {
      ctx.waitUntil(fetch(env.GATEWAY_HEALTH_URL, { signal: AbortSignal.timeout(30000) }).catch(() => {}));
    }
    // Discord APIの呼び出し回数(サブリクエスト)の残りを、機能どうしで分け合う(無料枠は1回50件まで)。features の順に使う
    const budget = { left: Number(env.SUBREQUEST_BUDGET) || 35 };
    for (const f of features) {
      try {
        await f.scheduled?.(env, budget);
      } catch (e) {
        console.error(e);
      }
    }
  },

  async fetch(req, env, ctx) {
    const url = new URL(req.url);

    // Gateway(Render)が転送前の絞り込みに使う一覧。機能ごとに { [コマンド名]: 一覧 } で返す
    // (一覧を持っていない機能は含めない。Gateway側は、取れていない間は絞らず全部転送する)
    if (req.method === "GET" && url.pathname === "/internal/targets") {
      if (!fromGateway(req, env)) return new Response("unauthorized", { status: 401 });
      // 機能ごとの KV・D1 の読み込みは互いに関係しないので、まとめて待つ
      const list = features.filter((f) => f.gatewayTargets);
      const values = await Promise.all(list.map((f) => f.gatewayTargets(env)));
      return Response.json(Object.fromEntries(list.map((f, n) => [f.key ?? f.command.name, values[n]])));
    }

    // Gateway(Render)からのイベント
    if (req.method === "POST" && url.pathname === "/internal/gateway") {
      if (!fromGateway(req, env)) return new Response("unauthorized", { status: 401 });
      let event;
      try {
        event = await req.json();
      } catch {
        return new Response("bad request", { status: 400 });
      }
      // 受け取ったらすぐ200を返し、処理は裏で行う(Gateway側を待たせない)
      ctx.waitUntil(
        Promise.all(
          features.map(async (f) => {
            try {
              await f.handleGatewayEvent?.(event, env, ctx);
            } catch (e) {
              console.error(e);
            }
          })
        )
      );
      return new Response("ok");
    }

    // プライバシーポリシー・利用規約(運営者の連絡先は環境変数 PRIVACY_CONTACT)
    if (req.method === "GET" && (url.pathname === "/privacy" || url.pathname === "/terms")) {
      const render = url.pathname === "/privacy" ? renderPrivacy : renderTerms;
      return new Response(render({ contact: env.PRIVACY_CONTACT }), { headers: { "content-type": "text/html; charset=utf-8" } });
    }

    // 認証の Web認証のページ(/v/<token>。features/verify/web.js)
    if (url.pathname.startsWith("/v/")) return handleWeb(req, env);

    // Discord Interactions Endpoint URL には https://<worker>/interactions を登録する
    if (req.method === "POST" && url.pathname === "/interactions") {
      const body = await req.text();
      if (!(await verifySignature(req, body, env.DISCORD_PUBLIC_KEY))) {
        return new Response("invalid request signature", { status: 401 });
      }
      const i = JSON.parse(body);
      i.origin = url.origin; // このWorkerのURL(Web認証のリンクを作るため)
      if (i.type === 1) return json({ type: 1 }); // PING
      // 4 = オプションの入力候補(オートコンプリート)。失敗しても空の候補を返す(入力はそのまま続けられる)
      if (i.type === 4) {
        const f = byCommand(i.data.name);
        const choices = await Promise.resolve(f?.handleAutocomplete?.(i, env)).catch((e) => (console.error(e), []));
        return json({ type: 8, data: { choices: choices ?? [] } });
      }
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

// /bump カテゴリ: bump検知・通知(/bump setup status disable backfill)と、毎分のcron、Gatewayからのリアルタイム検知
// 機能の入口。worker.js は features/index.js の一覧からここを呼ぶ
import { BOARDS } from "./boards.js";
import { fmt } from "../../lib/page.js";
import { dc } from "../../lib/discord.js";
import { json, reply, canManage } from "../../lib/interactions.js";
import { loadCfg, saveCfg, loadGuildState, deleteGuild, boardsOf } from "./store.js";
import { backfill, runCron } from "./notify.js";

export { command } from "./command.js";
export { handleGatewayEvent } from "./realtime.js";

// cron(毎分)で呼ばれる
export const scheduled = (env) => runCron(env);

// Gateway(Render)が転送前の絞り込みに使う一覧: { [サーバーID]: { channelId, botIds } }
// 設定済みのサーバー・通知チャンネル・有効なボードのbotだけを転送すれば足りる
export async function gatewayTargets(env) {
  const cfg = await loadCfg(env);
  return Object.fromEntries(
    Object.entries(cfg).map(([gid, c]) => [gid, { channelId: c.channelId, botIds: boardsOf(c).map((b) => b.botId) }])
  );
}

// サブコマンド(type 1)の中のオプションを取り出す
const subOf = (i) => i.data.options?.find((o) => o.type === 1);
const opt = (i, name) => subOf(i)?.options?.find((o) => o.name === name)?.value;

export async function handleCommand(i, env, ctx) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  if (!canManage(i)) return reply("このコマンドには「サーバーの管理」権限が必要です。");

  const gid = i.guild_id;
  switch (subOf(i)?.name) {
    case "setup":
      return setup(i, env, gid);
    case "status":
      return status(env, gid);
    case "disable":
      return disable(env, gid);
    case "backfill":
      return startBackfill(i, env, ctx, gid);
    default:
      return reply("未対応のコマンドです。");
  }
}

async function setup(i, env, gid) {
  const channelId = opt(i, "channel");
  const roleId = opt(i, "role") ?? null;

  // 3秒以内に返す必要があるので、確認は1回だけ(メッセージを読めるか)
  const probe = await dc(env, `/channels/${channelId}/messages?limit=1`);

  const cfg = await loadCfg(env);
  cfg[gid] = { channelId, roleId, boards: cfg[gid]?.boards };
  await saveCfg(env, cfg);

  const lines = [
    "設定しました。",
    `通知チャンネル: <#${channelId}>`,
    `メンションロール: ${roleId ? `<@&${roleId}>` : "なし"}`,
    "次のcron(1分以内)から監視を始めます。過去のbumpから予約したいときは /bump backfill を使ってください。",
  ];
  if (!probe.ok) {
    lines.push("⚠️ このチャンネルのメッセージを読めませんでした。botに「チャンネルを見る」「メッセージ履歴を読む」「メッセージを送信」権限があるか確認してください。");
  }
  if (roleId) {
    lines.push("※ ロールが「メンション不可」の場合は、botに「@everyone、@here、全てのロールにメンション」権限が必要です。");
  }
  return reply(lines.join("\n"));
}

async function status(env, gid) {
  const c = (await loadCfg(env))[gid];
  if (!c) return reply("まだ設定されていません。/bump setup で通知チャンネルを設定してください。");

  const gs = await loadGuildState(env, gid);
  const now = Date.now();
  const rows = boardsOf(c).map((b) => {
    const s = gs[b.key];
    // notifying は通知の送信中(送信に失敗して再試行を待っている場合も含む)
    if (s?.phase === "cooldown" || s?.phase === "notifying") {
      const at = s.bumpedAt + b.cooldownMs;
      return `${b.name}: ${at > now ? `${fmt(at)} に通知予定` : "まもなく通知"}`;
    }
    return `${b.name}: bump待ち`;
  });
  return reply(
    [`通知チャンネル: <#${c.channelId}>`, `メンションロール: ${c.roleId ? `<@&${c.roleId}>` : "なし"}`, ...rows].join("\n")
  );
}

async function disable(env, gid) {
  const cfg = await loadCfg(env);
  if (!cfg[gid]) return reply("すでに停止しています。");
  delete cfg[gid];
  await saveCfg(env, cfg);
  await deleteGuild(env, gid);
  return reply("bump通知を停止して、設定を削除しました。再開するときは /bump setup を使ってください。");
}

// 履歴取得に時間がかかるので、先に「考え中」を返して、あとから本文を書き換える
function startBackfill(i, env, ctx, gid) {
  const board = opt(i, "board") ?? "all";

  ctx.waitUntil(
    (async () => {
      let msg;
      try {
        const c = (await loadCfg(env))[gid];
        if (!c) {
          msg = "先に /bump setup で通知チャンネルを設定してください。";
        } else {
          // 状態の書き換えは D1 の条件付きUPDATE/UPSERT なので、cronやGatewayと同時でも互いを潰さない
          const keys = board === "all" ? BOARDS.map((b) => b.key) : [board];
          const { lines } = await backfill(env, gid, c, keys);
          msg = lines.join("\n") || "対象のボードがありません。";
        }
      } catch (e) {
        msg = `失敗しました（${e.message}）`;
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

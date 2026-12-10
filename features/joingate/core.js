// Join Gate の対応(Gateway から転送された JOIN_GATE)
// 条件の確認は Gateway(Render)のメモリで行う(rules.js)。Worker に届くのは、当てはまった人のまとめ(5秒ごと、最大25人)だけ
// Discord APIは、ログ1 + 対応(タイムアウト・キック)を選んだときは1人1回(最大25)
import { dc, send } from "../../lib/discord.js";
import { secureLog } from "../secure/store.js";
import { CHECKS } from "./rules.js";
import { loadJg, actionOf } from "./config.js";

const SOURCE = "Join Gate";
const ID = /^\d{15,25}$/;

// ログの送り先: 設定のログチャンネル → なければセキュリティログ
async function gateLog(env, gid, cfg, embed) {
  if (!cfg.logChannelId) return secureLog(env, gid, embed);
  const r = await send(env, cfg.logChannelId, { embeds: [{ ...embed, timestamp: new Date().toISOString() }], allowed_mentions: { parse: [] } }).catch(() => null);
  if (r?.ok) return true;
  return secureLog(env, gid, { ...embed, footer: { text: `⚠️ Join Gate のログチャンネルに送れませんでした(${r?.status ?? "エラー"})` } });
}

// 対応する。成功(または相手がもういない)なら null、失敗なら HTTPステータス
async function act(env, gid, uid, a, audit) {
  const headers = { "X-Audit-Log-Reason": encodeURIComponent(audit.slice(0, 400)) };
  let r;
  if (a.kind === "kick") r = await dc(env, `/guilds/${gid}/members/${uid}`, { method: "DELETE", headers });
  else if (a.kind === "timeout")
    r = await dc(env, `/guilds/${gid}/members/${uid}`, { method: "PATCH", headers, body: JSON.stringify({ communication_disabled_until: new Date(Date.now() + a.sec * 1000).toISOString() }) });
  else return null;
  return r.ok || r.status === 404 ? null : r.status;
}

const reasonsOf = (f) => (Array.isArray(f) ? f.filter((k) => CHECKS[k]).map((k) => CHECKS[k].short) : []);

// event: { type: "JOIN_GATE", guild_id, users: [{ id, f: 当てはまった条件, age: 作成からの日数 }] }
export async function handleGate(event, env) {
  const gid = event.guild_id;
  if (!ID.test(gid ?? "") || !Array.isArray(event.users)) return;
  const cfg = await loadJg(env, gid);
  if (!cfg.enabled) return;
  const users = event.users.filter((u) => ID.test(u?.id ?? "") && u.id !== env.DISCORD_APP_ID).slice(0, 25);
  if (!users.length) return;
  const a = actionOf(cfg.action);

  let failed = 0;
  const lines = [];
  for (const u of users) {
    const why = reasonsOf(u.f);
    const err = await act(env, gid, u.id, a, `${SOURCE}: ${why.join("・")}`);
    if (err) failed++;
    const age = Number.isFinite(u.age) ? `作成 ${u.age}日前` : "";
    lines.push(`<@${u.id}>(${u.id}) — ${[age, why.join("・")].filter(Boolean).join(" / ")}${err ? ` → ⚠️ ${a.label}に失敗(${err})` : ""}`);
  }
  await gateLog(env, gid, cfg, {
    title: `🚪 Join Gate: 条件に当てはまる参加 ${users.length}人`,
    description: [
      `**対応:** ${a.label}${failed ? ` / ⚠️ ${failed}人は失敗しました(botの権限と、botのロールの位置を確認してください)` : ""}`,
      "",
      ...lines,
    ]
      .join("\n")
      .slice(0, 4000),
    color: failed ? 0xed4245 : 0x95a5a6,
  });
}

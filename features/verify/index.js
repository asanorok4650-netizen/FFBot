// 認証(verify)の動作: 認証パネルのボタン → (方式によっては問題のモーダル)→ 認証用ロールの付与・未認証ロールの解除
// 参加時には、Gateway(Render)から転送された MEMBER_ADD を受けて未認証ロールを付与する
// 設定は /secure verify の編集パネル(panel.js)で行う。このモジュールにスラッシュコマンドはない
//
// custom_id: verify_go(認証パネルのボタン)/ verify_ans:<期限>:<署名>(問題のモーダル)/ verify_p:… verify_m:…(編集パネル)
// 問題の答えは保存しない。「サーバー・ユーザー・期限・答え」の署名を custom_id に入れ、送信された答えで署名を作り直して照合する
import { dc, editOriginal } from "../../lib/discord.js";
import { json, reply } from "../../lib/interactions.js";
import { label, textInput, modalValues, str } from "../../lib/ui.js";
import { secureLog } from "../secure/store.js";
import { loadVc, joinGuilds, joinActive, isReady } from "./config.js";
import { handlePanel } from "./panel.js";

export const prefix = "verify_";
export const key = "verify"; // /internal/targets での名前(command がないため)

const CHALLENGE_MS = 5 * 60_000; // 問題の有効期限
const DAY = 24 * 60 * 60_000;

// Gateway(Render)が転送前の絞り込みに使う一覧: { guildIds: [参加時に未認証ロールを付けるサーバー] }
export async function gatewayTargets(env) {
  return { guildIds: await joinGuilds(env) };
}

// ---------- 署名(答えを保存せずに照合する) ----------
const enc = new TextEncoder();
let signKey;
const keyOf = (env) =>
  (signKey ??= crypto.subtle.importKey("raw", enc.encode(`ffbot-verify:${env.DISCORD_TOKEN}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]));
async function sign(env, text) {
  const b = new Uint8Array(await crypto.subtle.sign("HMAC", await keyOf(env), enc.encode(text)));
  return [...b.slice(0, 12)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const normalize = (s) => str(s).toUpperCase().replace(/\s+/g, "");

// ---------- 問題 ----------
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 見間違えやすい文字(I, O, 0, 1)は使わない
const rand = (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n;

function challenge(method) {
  if (method === "math") {
    const a = 3 + rand(17);
    const b = 1 + rand(a - 1); // 引き算でも答えが正になるように
    const plus = rand(2) === 0;
    return { question: `${a} ${plus ? "+" : "-"} ${b} = ?(数字で入力)`, answer: String(plus ? a + b : a - b) };
  }
  const code = Array.from({ length: 6 }, () => CODE_CHARS[rand(CODE_CHARS.length)]).join("");
  return { question: `次のコードを入力: ${code}`, answer: code };
}

// ---------- 認証できるかの確認 ----------
const createdAt = (id) => Number((BigInt(id) >> 22n) + 1420070400000n);

function precheck(i, cfg) {
  if (!isReady(cfg)) return "認証の設定がまだ終わっていません。管理者に連絡してください。";
  const roles = new Set(i.member.roles ?? []);
  const done = cfg.verifiedRoles.every((r) => roles.has(r)) && !(cfg.unverifiedRole && roles.has(cfg.unverifiedRole));
  if (done) return "すでに認証済みです。";
  if (cfg.minAgeDays > 0) {
    const age = Date.now() - createdAt(i.member.user.id);
    if (age < cfg.minAgeDays * DAY) {
      return `アカウントを作成してから${cfg.minAgeDays}日以上たつと認証できます(あと約${Math.ceil((cfg.minAgeDays * DAY - age) / DAY)}日)。`;
    }
  }
  return null;
}

// ---------- ロールの付与・解除 ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function setRole(env, gid, uid, rid, method, reason) {
  for (let n = 0; n < 3; n++) {
    const r = await dc(env, `/guilds/${gid}/members/${uid}/roles/${rid}`, { method, headers: { "X-Audit-Log-Reason": encodeURIComponent(reason) } });
    if (r.status !== 429) return r.ok;
    const wait = (await r.json().catch(() => ({}))).retry_after ?? 1;
    await sleep(Math.min(wait, 5) * 1000);
  }
  return false;
}

// 認証用ロールを付与して、未認証ロールを外す。持っているロールはインタラクションに入っているので、取得し直さない
async function grant(i, env, cfg) {
  const gid = i.guild_id;
  const uid = i.member.user.id;
  const has = new Set(i.member.roles ?? []);
  const add = cfg.verifiedRoles.filter((r) => !has.has(r));
  const remove = cfg.unverifiedRole && has.has(cfg.unverifiedRole) ? [cfg.unverifiedRole] : [];
  const results = await Promise.all([
    ...add.map((r) => setRole(env, gid, uid, r, "PUT", "認証")),
    ...remove.map((r) => setRole(env, gid, uid, r, "DELETE", "認証")),
  ]);
  if (results.every(Boolean)) {
    await secureLog(env, gid, { title: "✅ 認証", description: `<@${uid}> が認証しました`, color: 0x57f287 });
    return "✅ 認証しました。";
  }
  await secureLog(env, gid, { title: "⚠️ 認証のロール変更に失敗", description: `<@${uid}>: botの「ロールの管理」権限と、botのロールが付与・解除するロールより上にあるか確認してください。`, color: 0xed4245 });
  return "⚠️ ロールを変更できませんでした。管理者に連絡してください(botの権限・ロールの位置の問題です)。";
}

// 先に「考え中」(本人だけに見える)で応答して、ロールを変えてから書き換える
function grantLater(i, env, ctx, cfg) {
  ctx.waitUntil(grant(i, env, cfg).then((msg) => editOriginal(i, msg), (e) => editOriginal(i, `⚠️ 失敗しました(${e.message})`)));
  return json({ type: 5, data: { flags: 64 } });
}

// ---------- ボタン・モーダル ----------
export async function handleComponent(i, env, ctx) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  const id = i.data.custom_id ?? "";
  if (id.startsWith("verify_p:") || id.startsWith("verify_m:")) return handlePanel(i, env, ctx);

  const gid = i.guild_id;
  const uid = i.member.user.id;

  if (id === "verify_go") {
    const cfg = await loadVc(env, gid);
    const problem = precheck(i, cfg);
    if (problem) return reply(problem);
    if (cfg.method === "button") return grantLater(i, env, ctx, cfg);

    const c = challenge(cfg.method);
    const exp = (Date.now() + CHALLENGE_MS).toString(36);
    const sig = await sign(env, `${gid}:${uid}:${exp}:${c.answer}`);
    return json({
      type: 9,
      data: {
        custom_id: `verify_ans:${exp}:${sig}`,
        title: "認証",
        components: [label(c.question, textInput("answer", { max: 10 }))],
      },
    });
  }

  if (id.startsWith("verify_ans:")) {
    const [, exp, sig] = id.split(":");
    if (!exp || !sig || parseInt(exp, 36) < Date.now()) return reply("時間切れです。もう一度ボタンを押してください。");
    const answer = normalize(modalValues(i).answer);
    if ((await sign(env, `${gid}:${uid}:${exp}:${answer}`)) !== sig) return reply("答えが違います。もう一度ボタンを押して、新しい問題に答えてください。");
    const cfg = await loadVc(env, gid);
    const problem = precheck(i, cfg);
    if (problem) return reply(problem);
    return grantLater(i, env, ctx, cfg);
  }

  return reply("未対応の操作です。");
}

// ---------- 参加時(Gatewayから) ----------
// event: { type: "MEMBER_ADD", guild_id, user_id, bot }
export async function handleGatewayEvent(event, env) {
  if (event.type !== "MEMBER_ADD" || event.bot || !event.guild_id || !event.user_id) return;
  const cfg = await loadVc(env, event.guild_id);
  if (!joinActive(cfg)) return;
  const ok = await setRole(env, event.guild_id, event.user_id, cfg.unverifiedRole, "PUT", "参加時の未認証ロール");
  if (!ok) {
    console.error(`verify: guild ${event.guild_id} で未認証ロールを付与できませんでした`);
    await secureLog(env, event.guild_id, {
      title: "⚠️ 未認証ロールを付与できませんでした",
      description: `<@${event.user_id}>: botの「ロールの管理」権限と、botのロールが <@&${cfg.unverifiedRole}> より上にあるか確認してください。`,
      color: 0xed4245,
    });
  }
}

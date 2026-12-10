// 認証(verify)の動作: 認証パネルのボタン → (方式によっては問題のモーダル)→ 認証用ロールの付与・未認証ロールの解除
// 参加時には、Gateway(Render)から転送された MEMBER_ADD を受けて未認証ロールを付与する
// 設定は /secure panel の認証の編集パネル(panel.js)で行う。スラッシュコマンドはなく、右クリックメニューの「再認証させる」だけ(reverify.js)
//
// custom_id: verify_go(認証パネルのボタン)/ verify_ans:<期限>:<署名>(問題のモーダル)/ verify_p:… verify_m:…(編集パネル)/ verify_rv:…(Web認証の承認待ち。web.js)
//            verify_re:<ユーザー>(右クリックメニュー「再認証させる」の理由のモーダル。reverify.js)
// 方式が web(Web認証・サブ垢対策)のときは、ボタンで本人だけに見えるリンクを返し、Worker のページで認証する(web.js)
// Anti-Join Raid の対応で「認証パネルを一時停止」しているあいだは、ボタン・問題の答え・Web認証を受け付けない(features/joinraid/state.js verifyPaused)
// 問題の答えは保存しない。「サーバー・ユーザー・期限・答え」の署名を custom_id に入れ、送信された答えで署名を作り直して照合する
import { editOriginal } from "../../lib/discord.js";
import { json, reply } from "../../lib/interactions.js";
import { label, textInput, modalValues } from "../../lib/ui.js";
import { sign, rand, randomCode, normalize, expOf, expired } from "../../lib/challenge.js";
import { secureLog } from "../secure/store.js";
import { precheck, setRole, applyRoles, ROLE_FAIL_LOG, ROLE_FAIL_TEXT } from "./grant.js";
import { loadVc, joinGuilds, joinActive } from "./config.js";
import { hashReady } from "./store.js";
import { webLink, handleReview } from "./web.js";
import { handlePanel } from "./panel.js";
import { handleReverify } from "./reverify.js";
import { verifyPaused, VERIFY_PAUSED_TEXT } from "../joinraid/state.js";

export const prefix = "verify_";
export const key = "verify"; // /internal/targets での名前(command がないため)
export { scheduled } from "./web.js"; // Web認証の古い記録を1日1回消す
export { commands } from "./command.js"; // 右クリックメニュー「再認証させる」
export { handleCommand } from "./reverify.js";

const CHALLENGE_MS = 5 * 60_000; // 問題の有効期限

// Gateway(Render)が転送前の絞り込みに使う一覧: { guildIds: [参加時に未認証ロールを付けるサーバー] }
export async function gatewayTargets(env) {
  return { guildIds: await joinGuilds(env) };
}

// ---------- 問題 ----------

function challenge(method) {
  if (method === "math") {
    const a = 3 + rand(17);
    const b = 1 + rand(a - 1); // 引き算でも答えが正になるように
    const plus = rand(2) === 0;
    return { question: `${a} ${plus ? "+" : "-"} ${b} = ?(数字で入力)`, answer: String(plus ? a + b : a - b) };
  }
  const code = randomCode(6);
  return { question: `次のコードを入力: ${code}`, answer: code };
}

// ---------- 認証できるかの確認 ----------
// 認証用ロールを付与して、未認証ロールを外す。持っているロールはインタラクションに入っているので、取得し直さない
async function grant(i, env, cfg) {
  const gid = i.guild_id;
  const uid = i.member.user.id;
  if (await applyRoles(env, gid, uid, i.member.roles, cfg)) {
    await secureLog(env, gid, { title: "✅ 認証", description: `<@${uid}> が認証しました`, color: 0x57f287 });
    return "✅ 認証しました。";
  }
  await secureLog(env, gid, ROLE_FAIL_LOG(uid));
  return ROLE_FAIL_TEXT;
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
  if (id.startsWith("verify_rv:")) return handleReview(i, env, ctx);
  if (id.startsWith("verify_re:")) return handleReverify(i, env, ctx);

  const gid = i.guild_id;
  const uid = i.member.user.id;

  if (id === "verify_go") {
    const [cfg, paused] = await Promise.all([loadVc(env, gid), verifyPaused(env, gid)]);
    if (paused) return reply(VERIFY_PAUSED_TEXT); // Anti-Join Raid の対応中
    const problem = precheck(i.member, cfg);
    if (problem) return reply(problem);
    if (cfg.method === "button") return grantLater(i, env, ctx, cfg);
    if (cfg.method === "web") {
      if (!hashReady(env) || !i.origin) return reply("Web認証の準備ができていません。管理者に連絡してください。");
      const url = await webLink(env, i.origin, gid, uid);
      return json({
        type: 4,
        data: {
          flags: 64,
          content: "下のボタンからブラウザを開いて認証してください(10分以内)。\nサブアカウント対策のため、ブラウザの情報と接続元を確認します。",
          components: [{ type: 1, components: [{ type: 2, style: 5, label: "ブラウザで認証する", url }] }],
        },
      });
    }

    const c = challenge(cfg.method);
    const exp = expOf(CHALLENGE_MS);
    const sig = await sign(env, "verify", `${gid}:${uid}:${exp}:${c.answer}`);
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
    if (!sig || expired(exp)) return reply("時間切れです。もう一度ボタンを押してください。");
    const answer = normalize(modalValues(i).answer);
    if ((await sign(env, "verify", `${gid}:${uid}:${exp}:${answer}`)) !== sig) return reply("答えが違います。もう一度ボタンを押して、新しい問題に答えてください。");
    const [cfg, paused] = await Promise.all([loadVc(env, gid), verifyPaused(env, gid)]);
    if (paused) return reply(VERIFY_PAUSED_TEXT);
    const problem = precheck(i.member, cfg);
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

// 再認証させる: メンバーを右クリック → アプリ →「再認証させる」→ 理由のモーダル → 認証用ロールを外し、未認証ロールを付けて、DM で再認証を頼む
// Web認証を入れる前に認証した人に、もう一度(端末やブラウザの記録が残る形で)認証してもらうためのもの
// 警告されたときにも自動で求められる(autoReverify。設定の autoReverify がオンのとき)。DM の本文は設定の reverifyText(/secure panel の認証の「⚙️ 条件・再認証」)
// custom_id: verify_re:<ユーザー>(理由のモーダル)
import { dc, send, editOriginal } from "../../lib/discord.js";
import { json, reply, canManage } from "../../lib/interactions.js";
import { str, modalValues } from "../../lib/ui.js";
import { secureLog } from "../secure/store.js";
import { loadVc, isReady, REVERIFY_TEXT } from "./config.js";
import { revokeRoles, isVerified } from "./grant.js";
import { hashReady, hasPrint } from "./store.js";

const pendKey = (gid, uid) => `verify:pend:${gid}:${uid}`; // web.js と同じ(承認待ちの目印)

// 右クリックメニュー → 理由のモーダル
export async function handleCommand(i, env) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  if (!canManage(i)) return reply("この操作には「サーバーの管理」権限が必要です。");
  const uid = i.data.target_id;
  const user = i.data.resolved?.users?.[uid];
  if (!user) return reply("相手の情報を取得できませんでした。");
  if (user.bot) return reply("botには使えません。");
  if (uid === i.member.user.id) return reply("自分には使えません。");
  if (!i.data.resolved?.members?.[uid]) return reply("このサーバーにいない人には使えません。");
  if (!isReady(await loadVc(env, i.guild_id))) return reply("認証の設定がまだです。/secure panel の認証から設定してください。");
  return json({
    type: 9,
    data: {
      custom_id: `verify_re:${uid}`,
      title: `再認証させる: ${user.global_name ?? user.username}`.slice(0, 45),
      components: [
        { type: 18, label: "理由(任意)", description: "認証用ロールを外し、未認証ロールを付けて、DM で再認証を頼みます。理由は DM とログに載ります", component: { type: 4, custom_id: "reason", style: 2, required: false, max_length: 300 } },
      ],
    },
  });
}

// モーダルの送信 → 先に「考え中」で応答して、ロールの変更・DM・ログ
export async function handleReverify(i, env, ctx) {
  if (!canManage(i)) return reply("この操作には「サーバーの管理」権限が必要です。");
  const uid = i.data.custom_id.split(":")[1];
  if (!/^\d{15,25}$/.test(uid ?? "")) return reply("未対応の操作です。");
  const reason = str(modalValues(i).reason);
  ctx.waitUntil(reverify(env, i.guild_id, uid, { by: i.member.user, reason }).then((msg) => editOriginal(i, msg), (e) => editOriginal(i, `⚠️ 失敗しました(${e.message})`)));
  return json({ type: 5, data: { flags: 64 } });
}

// 認証用ロールを外して未認証ロールを付け、DM で再認証を頼み、ログに残す。結果の文を返す
// o: { by: { id, username }(実行した人。自動なら bot), reason, auto?(自動のときのログのタイトルの補足), member?(取得済みなら取り直さない), guildName?, cfg? }
async function reverify(env, gid, uid, o) {
  const cfg = o.cfg ?? (await loadVc(env, gid));
  if (!isReady(cfg)) return "認証の設定がまだです。/secure panel の認証から設定してください。";
  let member = o.member;
  if (!member) {
    const mr = await dc(env, `/guilds/${gid}/members/${uid}`);
    if (mr.status === 404) return "このサーバーにいないため、何もしませんでした。";
    if (!mr.ok) return `⚠️ メンバー情報を取得できませんでした(${mr.status})。`;
    member = await mr.json();
  }

  const r = await revokeRoles(env, gid, uid, member.roles, cfg, `/secure panel(認証): 再認証を求める (${o.by.username})`);
  if (r.failed.length && !r.removed.length && !r.added) {
    return `⚠️ ロールを変更できませんでした(${r.failed.map((x) => `<@&${x}>`).join(" ")})。botの「ロールの管理」権限と、botのロールの位置を確認してください。`;
  }
  // 承認待ち(Web認証のサブ垢の疑い)は消して、最初からやり直してもらう。拒否(ng)は残す
  if ((await env.KV.get(pendKey(gid, uid))) === "1") await env.KV.delete(pendKey(gid, uid)).catch(() => {});

  const dmOk = await sendDm(env, gid, uid, cfg, o.reason, o.guildName);
  const roleLines = [
    r.removed.length ? `外したロール: ${r.removed.map((x) => `<@&${x}>`).join(" ")}` : null,
    r.added ? `付けたロール: <@&${cfg.unverifiedRole}>` : null,
    r.failed.length ? `⚠️ 変更できなかったロール: ${r.failed.map((x) => `<@&${x}>`).join(" ")}` : null,
  ].filter(Boolean);
  await secureLog(env, gid, {
    title: `🔁 再認証を求めました${o.auto ? `(${o.auto})` : ""}`,
    description: [
      o.auto ? `<@${uid}>(${uid})に、自動で再認証を求めました。` : `<@${uid}>(${uid})に、<@${o.by.id}> が再認証を求めました。`,
      o.reason ? `理由: ${o.reason}` : null,
      ...roleLines,
      dmOk ? "DM: 送りました" : "DM: 送れませんでした(DM を受け取らない設定など)",
    ]
      .filter(Boolean)
      .join("\n")
      .slice(0, 4000),
    color: 0xf0b232,
  });
  return [
    `🔁 <@${uid}> に再認証を求めました。`,
    ...roleLines,
    !r.removed.length && !r.added && !r.failed.length ? "(変更するロールはありませんでした)" : null,
    dmOk ? "DM を送りました。" : "⚠️ DM を送れませんでした(DM を受け取らない設定など)。認証チャンネルで案内してください。",
  ]
    .filter(Boolean)
    .join("\n");
}

// ---------- 警告されたときの自動再認証(features/warn/core.js の issueWarning から) ----------
// 方式が Web認証で、Web認証の記録(フィンガープリント)がない認証済みの人 = Web認証を入れる前に認証した人に、再認証を求める
// 認証済みの人だけが対象なので、一度求めた人(ロールを外された人)には、続けて警告されても二度は送らない
// 対象外なら null、求めたら { ok, text(結果の文) } を返す
export async function autoReverify(env, gid, uid, { warningId, guildName } = {}) {
  const cfg = await loadVc(env, gid);
  if (!cfg.autoReverify || cfg.method !== "web" || !hashReady(env) || !isReady(cfg)) return null;
  if (await hasPrint(env, gid, uid)) return null;
  const mr = await dc(env, `/guilds/${gid}/members/${uid}`);
  if (!mr.ok) return null; // サーバーにいない(処分で抜けた)など
  const member = await mr.json();
  if (member.user?.bot || !isVerified(member.roles, cfg)) return null;
  const text = await reverify(env, gid, uid, {
    cfg,
    member,
    guildName,
    by: { id: env.DISCORD_APP_ID, username: "警告時の自動再認証" },
    reason: `警告${warningId ? ` #${warningId}` : ""}を受けたため`,
    auto: `自動・警告${warningId ? ` #${warningId}` : ""}`,
  });
  return { ok: text.startsWith("🔁"), text };
}

async function sendDm(env, gid, uid, cfg, reason, guildName) {
  let name = guildName ?? null;
  if (name == null) {
    const g = await dc(env, `/guilds/${gid}`);
    name = g.ok ? (await g.json()).name : null;
  }
  const ch = await dc(env, "/users/@me/channels", { method: "POST", body: JSON.stringify({ recipient_id: uid }) });
  if (!ch.ok) return false;
  const post = cfg.posts?.[0];
  const body = {
    embeds: [
      {
        title: "🔁 再認証のお願い",
        description: [
          `${name ? `**${name}** ` : "サーバー"}の管理者から、もう一度認証するようお願いがありました。`,
          reason ? `理由: ${reason}` : null,
          "",
          cfg.reverifyText || REVERIFY_TEXT,
          post ? "下のボタンから認証パネルを開いてください。" : "サーバーの認証チャンネルで認証してください。",
        ]
          .filter((x) => x !== null)
          .join("\n")
          .slice(0, 4000),
        color: 0xf0b232,
      },
    ],
    components: post ? [{ type: 1, components: [{ type: 2, style: 5, label: "認証パネルを開く", url: `https://discord.com/channels/${gid}/${post.c}/${post.m}` }] }] : [],
    allowed_mentions: { parse: [] },
  };
  return (await send(env, (await ch.json()).id, body)).ok;
}

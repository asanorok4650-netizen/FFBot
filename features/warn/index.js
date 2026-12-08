// /warn: メンバーへの警告。警告ごとに重さ(1〜5点)を付け、有効期限内の合計が警告レベル。レベルに応じて自動で処分する
//   ・/warn user reason [points] … reason はテンプレートが入力候補に出る(自由入力も可)
//   ・右クリック → アプリ →「警告する」(メンバー)/「このメッセージで警告」(メッセージ。対象のメッセージへのリンクも残る)
//   ・ログのメッセージの「↩️ 取り消す」ボタン
// 設定・被警告者の一覧・取り消しは /secure panel の警告(panel.js)。custom_id: warn_p:(パネル) / warn_m:(右クリックのモーダル) / warn_undo:(ログのボタン)
import { editOriginal } from "../../lib/discord.js";
import { json, reply } from "../../lib/interactions.js";
import { str, modalValues } from "../../lib/ui.js";
import { USER_MENU, MESSAGE_MENU } from "./command.js";
import { loadWc, pointsFor, clampPoints, MAX_POINTS } from "./config.js";
import { canWarn, noPerm, targetProblem, issueWarning, revokeFromLog } from "./core.js";
import { appealPrefix, handleAppeal } from "./appeal.js";
export { scheduled } from "./appeal.js";
import { handlePanel } from "./panel.js";

export { command, commands } from "./command.js";
export const prefix = "warn_";

const optionsOf = (i) => Object.fromEntries((i.data.options ?? []).map((o) => [o.name, o]));
const linkOf = (gid, ch, mid) => `https://discord.com/channels/${gid}/${ch}/${mid}`;

// 先に「考え中」(本人にだけ見える)で返して、警告の結果で書き換える
function deferWarn(i, ctx, env, p) {
  ctx.waitUntil(
    issueWarning(env, p)
      .then((r) => r.text)
      .catch((e) => (console.error(e), `⚠️ 警告できませんでした(${e.message})。D1のマイグレーション 007-warn.sql が未適用の可能性があります。`))
      .then((text) => editOriginal(i, text))
  );
  return json({ type: 5, data: { flags: 64 } });
}

// 右クリックから開く、理由と重さの入力欄
async function warnModal(env, gid, user, rest) {
  const cfg = await loadWc(env, gid);
  const tpl = cfg.templates.slice(0, 25);
  return json({
    type: 9,
    data: {
      custom_id: ["warn_m", ...rest].join(":"),
      title: `警告: ${user.global_name ?? user.username}`.slice(0, 45),
      components: [
        ...(tpl.length
          ? [
              {
                type: 18,
                label: "理由のテンプレート",
                description: "選ぶと理由に入ります(下の欄に書くと、続けて追記されます)",
                component: { type: 3, custom_id: "tpl", required: false, min_values: 0, max_values: 1, placeholder: "テンプレートを選ぶ(任意)", options: tpl.map((t, n) => ({ label: t.reason.slice(0, 100), value: String(n), description: `${t.points}点` })) },
              },
            ]
          : []),
        { type: 18, label: "理由", description: tpl.length ? "テンプレートを選ばないときは必須" : undefined, component: { type: 4, custom_id: "reason", style: 2, required: !tpl.length, max_length: 500 } },
        {
          type: 18,
          label: "重さ",
          component: {
            type: 3,
            custom_id: "points",
            required: true,
            options: [
              { label: "自動(テンプレートの点数、なければ既定の点数)", value: "auto", default: true },
              ...Array.from({ length: MAX_POINTS }, (_, n) => ({ label: `${n + 1}点`, value: String(n + 1) })),
            ],
          },
        },
      ],
    },
  });
}

export async function handleCommand(i, env, ctx) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  const gid = i.guild_id;
  const cfg = await loadWc(env, gid);
  if (!canWarn(i, cfg)) return reply(noPerm(cfg));
  const resolved = i.data.resolved ?? {};

  // 右クリック → メンバー
  if (i.data.name === USER_MENU) {
    const uid = i.data.target_id;
    const user = resolved.users?.[uid];
    const member = resolved.members?.[uid] ?? null;
    const problem = targetProblem(i, user, member);
    if (problem) return reply(problem);
    return warnModal(env, gid, user, [uid, member ? 1 : 0]);
  }

  // 右クリック → メッセージ
  if (i.data.name === MESSAGE_MENU) {
    const msg = resolved.messages?.[i.data.target_id];
    const user = msg?.author;
    const member = user ? (resolved.members?.[user.id] ?? msg.member ?? null) : null;
    const problem = msg?.webhook_id ? "Webhookの投稿には警告できません。" : targetProblem(i, user, member);
    if (problem) return reply(problem);
    return warnModal(env, gid, user, [user.id, 1, msg.channel_id ?? i.channel_id, msg.id]);
  }

  // /warn user reason [points]
  const o = optionsOf(i);
  const uid = o.user?.value;
  const user = resolved.users?.[uid];
  const member = resolved.members?.[uid] ?? null;
  const problem = targetProblem(i, user, member);
  if (problem) return reply(problem);
  const reason = str(o.reason?.value);
  if (!reason) return reply("理由を入力してください。");
  return deferWarn(i, ctx, env, {
    gid,
    channelId: i.channel_id,
    moderator: i.member.user,
    user,
    inGuild: Boolean(member),
    reason,
    points: pointsFor(cfg, reason, o.points?.value),
  });
}

// 理由の入力候補(テンプレート)。入力中の文字を含むものを出す
export async function handleAutocomplete(i, env) {
  if (!i.guild_id) return [];
  const typed = str(optionsOf(i).reason?.value).toLowerCase();
  const { templates } = await loadWc(env, i.guild_id);
  return templates
    .filter((t) => !typed || t.reason.toLowerCase().includes(typed))
    .slice(0, 25)
    .map((t) => ({ name: `${t.reason}(${t.points}点)`.slice(0, 100), value: t.reason.slice(0, 100) }));
}

export async function handleComponent(i, env, ctx) {
  const id = i.data.custom_id;
  // 異議申し立て(DMのボタンからも届くので、サーバーの外でも受ける)
  if (appealPrefix.some((x) => id.startsWith(x))) return handleAppeal(i, env, ctx);
  if (!i.guild_id) return reply("サーバーの中で使ってください。");

  if (id.startsWith("warn_p:")) return handlePanel(i, env, ctx);
  const cfg = await loadWc(env, i.guild_id);
  if (!canWarn(i, cfg)) return reply(noPerm(cfg));

  // ログの「↩️ 取り消す」
  if (id.startsWith("warn_undo:")) {
    const res = await revokeFromLog(i, env, Number(id.slice("warn_undo:".length)));
    return res.message ? json({ type: 7, data: res.message }) : reply(res.text);
  }

  // 右クリックのモーダル: warn_m:<対象>:<サーバーにいる 1/0>[:<チャンネル>:<メッセージ>]
  if (i.type === 5 && id.startsWith("warn_m:")) {
    const [, uid, inGuild, ch, mid] = id.split(":");
    const m = modalValues(i);
    const t = cfg.templates[Number(m.tpl?.[0])];
    const text = str(m.reason);
    const reason = t && text ? `${t.reason} — ${text}` : (t?.reason ?? text);
    if (!reason) return reply("理由を入力するか、テンプレートを選んでください。");
    const sel = m.points?.[0];
    const points = sel && sel !== "auto" ? clampPoints(sel, cfg.defaultPoints) : (t?.points ?? pointsFor(cfg, reason, null));
    return deferWarn(i, ctx, env, {
      gid: i.guild_id,
      channelId: i.channel_id,
      moderator: i.member.user,
      user: { id: uid },
      inGuild: inGuild === "1",
      reason,
      points,
      link: mid ? linkOf(i.guild_id, ch, mid) : undefined,
    });
  }

  return reply("未対応の操作です。");
}

// 警告の編集パネル(管理者のみ)。/secure panel(features/secure)の一覧のメニューから開く
//
// 画面:
//   設定     … ログの送信先 / 警告できるロール / [✏️ 警告文] [📣 チャンネル] [✉️ DM] [⏳ 期限・重さ] [📋 テンプレート] / [⚖️ 自動処分] [🙋 異議申し立て] [👥 被警告者一覧] [← 一覧に戻る]
//   異議申し立て … オン・オフ / 申し立て中ロール(選ぶ・作る)/ ロールの制限をチャンネルに設定(appeal.js)
//   自動処分 … レベルを選ぶ → そのレベルの処分を選ぶ(選んだレベルは custom_id で持ち回る: warn_p:act:<レベル>)
//   一覧     … 有効な警告があるメンバー(レベルの高い順、20人ずつ)。メンバーを選ぶと履歴
//   履歴     … 1人の警告(取り消し・期限切れも)。選んで取り消せる(warn_p:undo:<メンバー>)
import { json, reply, isAdmin } from "../../lib/interactions.js";
import { str, noteEmbed } from "../../lib/ui.js";
import { direct } from "../../lib/memo.js";
import { loadSecure } from "../secure/store.js";
import { dc, editOriginal } from "../../lib/discord.js";
import { loadTc } from "../ticket/config.js";
import { coverage, applyAppealRole } from "./appeal.js";
import { ACTIONS, MAX_LEVEL, MAX_POINTS, MAX_WARN_ROLES, actionOf, loadWc, saveWc, sinceOf, stepsText, templatesToText, parseTemplates, clampPoints, warningMessage } from "./config.js";
import { warnedUsers, historyOf, levelOf } from "./store.js";
import { revokeAndLog } from "./core.js";

const NO_PERM = "この操作には「管理者」権限が必要です。";
const COLOR = 0xf0b232;
const PAGE = 20;
const D1_NOTE = "⚠️ 警告の記録を読めませんでした。D1のマイグレーション 007-warn.sql が未適用の可能性があります。";

const button = (custom_id, text, style = 2, disabled = false) => ({ type: 2, style, custom_id, label: text, disabled });
const row = (...components) => ({ type: 1, components });
const ts = (ms, f = "d") => `<t:${Math.floor(ms / 1000)}:${f}>`;
const expireText = (cfg) => (cfg.expireDays > 0 ? `${cfg.expireDays}日(過ぎた警告はレベルに数えない)` : "無期限");

// /secure panel の一覧に出す1行(導入作業はいらない)
export async function warnSummary(env, gid, once = direct) {
  const cfg = await once(loadWc, env, gid);
  return { ready: true, text: `✅ 使用可 — 自動処分 ${stepsText(cfg)} / 期限 ${cfg.expireDays > 0 ? `${cfg.expireDays}日` : "なし"}` };
}

// ---------- 設定 ----------
export async function warnPanel(env, gid, note = "") {
  const [cfg, sec] = await Promise.all([loadWc(env, gid), loadSecure(env, gid)]);
  const log = cfg.logChannelId
    ? `<#${cfg.logChannelId}>`
    : sec.logChannelId
      ? `未設定(セキュリティログ <#${sec.logChannelId}> に送ります)`
      : "⚠️ 未設定(セキュリティログも未設定のため、ログは送りません。記録はパネルの一覧で見られます)";
  const tpl = cfg.templates.map((t) => `${t.reason}(${t.points}点)`).join(" / ");
  const who = cfg.warnRoles.length ? `${cfg.warnRoles.map((r) => `<@&${r}>`).join(" ")} を持つ人と管理者` : "「メンバーをタイムアウト」権限を持つ人と管理者(ロールを選ぶと、そのロールの人だけにできます)";
  const lines = [
    `**警告できる人:** ${who}`,
    `**ログ:** ${log}`,
    `**警告文の送り先:** 警告したチャンネル ${cfg.post ? "オン" : "オフ"} / 本人へのDM ${cfg.dm ? "オン" : "オフ"}`,
    `**有効期限:** ${expireText(cfg)}`,
    `**既定の重さ:** ${cfg.defaultPoints}点(テンプレートにない理由で、重さを指定しなかったとき)`,
    `**自動処分:** ${stepsText(cfg)}`,
    `**理由のテンプレート(${cfg.templates.length}件):** ${tpl ? tpl.slice(0, 600) : "なし"}`,
    `**異議申し立て:** ${cfg.appeal && cfg.appealRoleId ? `オン(申し立て中ロール <@&${cfg.appealRoleId}>)` : "オフ"}`,
    "",
    "警告: `/warn` か、メンバー・メッセージを右クリック → アプリ →「警告する」「このメッセージで警告」。",
    cfg.warnRoles.length
      ? "※ コマンドは最初「メンバーをタイムアウト」権限を持つ人にだけ表示されます。ロールの人にも表示するには、サーバー設定 → 連携サービス → このbot で、`/warn`・「警告する」・「このメッセージで警告」にロールを追加してください。"
      : null,
    "警告文には、対象のメンション・警告レベル・理由が必ず入ります。下は警告文の見本です。",
  ];
  // 見本(対象は自分の代わりに表示用の文字にする)
  const sample = warningMessage(cfg, { userId: "0", level: 3, points: 2, reason: "(理由)", action: actionOf(cfg.steps[0]?.action)?.label ?? "" }).embeds[0];
  const preview = JSON.parse(JSON.stringify(sample).replaceAll("<@0>", "@対象のメンバー"));
  return {
    embeds: [{ title: "⚠️ 警告", description: lines.filter((l) => l !== null).join("\n"), color: COLOR }, { ...preview, title: `[見本] ${preview.title}`.slice(0, 256) }, ...noteEmbed(note)],
    components: [
      row({ type: 6, custom_id: "warn_p:roles", placeholder: "🛡️ 警告できるロール(未選択なら「メンバーをタイムアウト」権限)", min_values: 0, max_values: MAX_WARN_ROLES, ...(cfg.warnRoles.length ? { default_values: cfg.warnRoles.map((id) => ({ id, type: "role" })) } : {}) }),
      row({ type: 8, custom_id: "warn_p:log", placeholder: "📝 ログの送信先(未設定ならセキュリティログ)", min_values: 0, max_values: 1, channel_types: [0, 5], ...(cfg.logChannelId ? { default_values: [{ id: cfg.logChannelId, type: "channel" }] } : {}) }),
      row(
        button("warn_p:text", "✏️ 警告文"),
        button("warn_p:post", `📣 チャンネル: ${cfg.post ? "オン" : "オフ"}`, cfg.post ? 1 : 2),
        button("warn_p:dm", `✉️ DM: ${cfg.dm ? "オン" : "オフ"}`, cfg.dm ? 1 : 2),
        button("warn_p:opts", "⏳ 期限・重さ"),
        button("warn_p:tpl", "📋 テンプレート")
      ),
      row(button("warn_p:acts", "⚖️ 自動処分"), button("warn_p:ap", "🙋 異議申し立て"), button("warn_p:list:0", "👥 被警告者一覧"), button("sc:home", "← 一覧に戻る")),
    ],
    allowed_mentions: { parse: [] },
  };
}

// ---------- 自動処分 ----------
async function actionsView(env, gid, note = "", lv = null) {
  const cfg = await loadWc(env, gid);
  const at = new Map(cfg.steps.map((s) => [s.at, s.action]));
  const lines = [
    `**現在の設定:** ${stepsText(cfg)}`,
    "",
    "警告レベル(有効な警告の点数の合計)が、設定したレベルに達したときに1回だけ処分します。",
    "1回の警告で複数の段を越えたときは、一番上の段の処分だけを行います。警告を取り消しても、処分は元に戻しません。",
    "下のメニューでレベルを選ぶと、そのレベルの処分を選べます。",
  ];
  const levelOptions = Array.from({ length: MAX_LEVEL }, (_, n) => {
    const v = n + 1;
    return { label: `Lv.${v}`, value: String(v), description: at.has(v) ? actionOf(at.get(v))?.label ?? at.get(v) : "処分なし", default: v === lv };
  });
  const components = [row({ type: 3, custom_id: "warn_p:lv", placeholder: "設定するレベルを選ぶ", options: levelOptions })];
  if (lv) {
    const cur = at.get(lv) ?? "none";
    components.push(
      row({
        type: 3,
        custom_id: `warn_p:act:${lv}`,
        placeholder: `Lv.${lv} の処分を選ぶ`,
        options: [{ label: "処分なし", value: "none", default: cur === "none" }, ...ACTIONS.map((a) => ({ label: a.label, value: a.value, default: a.value === cur }))],
      })
    );
  }
  components.push(row(button("warn_p:home", "← 警告の設定に戻る")));
  return { embeds: [{ title: "⚖️ 警告: 自動処分", description: lines.join("\n"), color: COLOR }, ...noteEmbed(note)], components, allowed_mentions: { parse: [] } };
}

// ---------- 異議申し立て ----------
async function appealView(env, gid, note = "") {
  const [cfg, tc] = await Promise.all([loadWc(env, gid), loadTc(env, gid)]);
  const cov = cfg.appealRoleId ? await coverage(env, gid, cfg.appealRoleId) : null;
  const covText = !cfg.appealRoleId
    ? "ロールを選ぶか作ると確認します"
    : cov.error
      ? `⚠️ チャンネル一覧を取得できませんでした(${cov.error})`
      : cov.missing
        ? `⚠️ ${cov.total}チャンネル中 ${cov.missing}件が未設定です。「🔒 ロールの制限を設定」を押してください`
        : `✅ 全${cov.total}チャンネルで発言を止めています`;
  const viewers = [tc.staffRoleId, ...cfg.warnRoles].filter(Boolean);
  const lines = [
    `**状態:** ${cfg.appeal && cfg.appealRoleId ? "オン(警告文に「🙋 異議を申し立てる」ボタンが付きます)" : cfg.appeal ? "⚠️ 申し立て中ロールを選ぶと有効になります" : "オフ"}`,
    `**申し立て中ロール:** ${cfg.appealRoleId ? `<@&${cfg.appealRoleId}>` : "未設定"}`,
    `**ロールの制限:** ${covText}`,
    `**申し立てのチャンネル:** チケットのカテゴリ${tc.categoryId ? ` <#${tc.categoryId}>` : "(未設定ならカテゴリなし)"}に作り、本人と ${viewers.length ? viewers.map((r) => `<@&${r}>`).join(" ") : "管理者"} が見られます`,
    "",
    "**流れ:** 警告された人が「🙋 異議を申し立てる」→ 内容を書く → 担当者とのチャンネルができる → 担当者が「✅ 認める」(警告を取り消す)か「❌ 却下」",
    "**タイムアウト中の人:** タイムアウトのままではチャンネルで発言できないので、申し立て中ロールを付けてからタイムアウトを解除します。申し立て中ロールはすべてのチャンネルで送信・リアクション・スレッド・ボイスの接続を拒否されています(読むことはできます)が、申し立てのチャンネルでは本人だけ発言できます。",
    "却下すると、残りの時間だけタイムアウトし直します。判断がないまま元のタイムアウトの時間が過ぎたら、ロールは自動で外れます。",
    "新しく作ったチャンネルは制限されていないので、作ったあとに「🔒 ロールの制限を設定」を押してください。チャンネルを閉じるのは、チケットと同じ「チケットを閉じる」ボタンです(チケットのログチャンネルが必要)。",
  ];
  return {
    embeds: [{ title: "🙋 警告: 異議申し立て", description: lines.join("\n"), color: COLOR }, ...noteEmbed(note)],
    components: [
      row({ type: 6, custom_id: "warn_p:aprole", placeholder: "🙋 申し立て中ロール", min_values: 0, max_values: 1, ...(cfg.appealRoleId ? { default_values: [{ id: cfg.appealRoleId, type: "role" }] } : {}) }),
      row(
        button("warn_p:aptoggle", `🙋 異議申し立て: ${cfg.appeal ? "オン" : "オフ"}`, cfg.appeal ? 1 : 2),
        button("warn_p:apcreate", "✨ ロールを作る", 2, Boolean(cfg.appealRoleId)),
        button("warn_p:apperm", "🔒 ロールの制限を設定", 2, !cfg.appealRoleId),
        button("warn_p:home", "← 警告の設定に戻る")
      ),
    ],
    allowed_mentions: { parse: [] },
  };
}

// 制限を設定して、結果の文を返す
async function runApplyRole(env, gid, rid, who) {
  const res = await applyAppealRole(env, gid, rid, who);
  if (res.error) return `⚠️ チャンネル一覧を取得できませんでした(${res.error})。`;
  return [
    res.done ? `✅ ${res.done}件のチャンネルで、<@&${rid}> の発言を止めました。` : "",
    res.failed.length ? `⚠️ ${res.failed.length}件は設定できませんでした(${[...new Set(res.failed)].join(", ")})。botの「ロールの管理」権限と、そのチャンネルを見られるか確認してください。` : "",
    res.rest ? `残り${res.rest}件あります。もう一度押してください。` : "",
  ]
    .filter(Boolean)
    .join("\n") || "すべてのチャンネルで設定済みです。";
}

// ---------- 被警告者一覧 ----------
async function listView(env, gid, page = 0, note = "") {
  const cfg = await loadWc(env, gid);
  let data;
  try {
    data = await warnedUsers(env, gid, sinceOf(cfg), { limit: PAGE, offset: page * PAGE });
  } catch (e) {
    console.error(e);
    return warnPanel(env, gid, D1_NOTE);
  }
  const { rows, total } = data;
  const lines = rows.map((r, n) => `${page * PAGE + n + 1}. **Lv.${r.level}** <@${r.user_id}>(${r.count}件・最後 ${ts(r.last, "R")})`);
  const pages = Math.max(1, Math.ceil(total / PAGE));
  return {
    embeds: [
      {
        title: `👥 警告: 被警告者一覧(${total}人)`,
        description: [`有効な警告(取り消し・期限切れを除く)があるメンバーを、レベルの高い順に表示します。有効期限: ${expireText(cfg)}`, "", ...(lines.length ? lines : ["いません。"])].join("\n").slice(0, 4000),
        color: COLOR,
        footer: { text: `${page + 1} / ${pages} ページ` },
      },
      ...noteEmbed(note),
    ],
    components: [
      row({ type: 5, custom_id: "warn_p:user", placeholder: "🔎 履歴を見るメンバーを選ぶ(一覧にいない人も選べます)" }),
      row(
        button(`warn_p:list:${page - 1}`, "◀ 前へ", 2, page <= 0),
        button(`warn_p:list:${page + 1}`, "次へ ▶", 2, page + 1 >= pages),
        button("warn_p:home", "← 警告の設定に戻る")
      ),
    ],
    allowed_mentions: { parse: [] },
  };
}

// ---------- 1人の履歴 ----------
async function userView(env, gid, uid, note = "") {
  const cfg = await loadWc(env, gid);
  const since = sinceOf(cfg);
  let list;
  let level;
  try {
    [list, level] = await Promise.all([historyOf(env, gid, uid), levelOf(env, gid, uid, since)]);
  } catch (e) {
    console.error(e);
    return warnPanel(env, gid, D1_NOTE);
  }
  const active = list.filter((w) => !w.revoked_at && w.created_at >= since);
  const lines = list.map((w) => {
    const state = w.revoked_at ? "(取り消し済み)" : w.created_at < since ? "(期限切れ)" : "";
    const body = `#${w.id} ${ts(w.created_at)} **+${w.points}点** ${w.reason.slice(0, 80)} — <@${w.moderator_id}>${w.link ? ` [メッセージ](${w.link})` : ""}`;
    return state ? `~~${body}~~ ${state}` : body;
  });
  const components = [];
  if (active.length) {
    components.push(
      row({
        type: 3,
        custom_id: `warn_p:undo:${uid}`,
        placeholder: "↩️ 取り消す警告を選ぶ(複数可)",
        min_values: 1,
        max_values: active.length,
        options: active.map((w) => ({ label: `#${w.id} +${w.points}点 ${w.reason}`.slice(0, 100), value: String(w.id), description: new Date(w.created_at).toISOString().slice(0, 10) })),
      })
    );
  }
  components.push(row({ type: 5, custom_id: "warn_p:user", placeholder: "🔎 ほかのメンバーの履歴を見る", default_values: [{ id: uid, type: "user" }] }));
  components.push(row(button("warn_p:list:0", "← 被警告者一覧"), button("warn_p:home", "← 警告の設定に戻る")));
  return {
    embeds: [
      {
        title: "📜 警告の履歴",
        description: [`<@${uid}> の警告レベル: **Lv.${level}**(有効 ${active.length}件)`, "", ...(lines.length ? lines : ["警告はありません。"]), list.length >= 15 ? "\n(新しい15件まで表示)" : ""].join("\n").slice(0, 4000),
        color: COLOR,
      },
      ...noteEmbed(note),
    ],
    components,
    allowed_mentions: { parse: [] },
  };
}

// ---------- モーダル ----------
const field = (labelText, description, component) => ({ type: 18, label: labelText, ...(description ? { description } : {}), component });
const input = (custom_id, { style = 1, value = "", required = true, max } = {}) => ({ type: 4, custom_id, style, required, ...(value ? { value } : {}), ...(max ? { max_length: max } : {}) });

const textModal = (cfg) => ({
  type: 9,
  data: {
    custom_id: "warn_p:text_s",
    title: "警告文の編集",
    components: [
      field("タイトル", "{user} {level} {points} {reason} {action} が使えます", input("title", { value: cfg.title, max: 256 })),
      field("本文", "対象・警告レベル・理由は、本文にかかわらず必ず表示されます", input("body", { style: 2, value: cfg.body, required: false, max: 1500 })),
      field("色(例 #F0B232)", null, input("color", { value: cfg.color, max: 7 })),
    ],
  },
});

const optsModal = (cfg) => ({
  type: 9,
  data: {
    custom_id: "warn_p:opts_s",
    title: "有効期限・既定の重さ",
    components: [
      field("有効期限(日)", "この日数が過ぎた警告はレベルに数えません。0 で無期限", input("days", { value: String(cfg.expireDays), max: 4 })),
      field(`既定の重さ(1〜${MAX_POINTS}点)`, "テンプレートにない理由で、重さを指定しなかったときの点数", input("points", { value: String(cfg.defaultPoints), max: 1 })),
    ],
  },
});

const tplModal = (cfg) => ({
  type: 9,
  data: {
    custom_id: "warn_p:tpl_s",
    title: "理由のテンプレート",
    components: [
      field("1行に1つ「理由 | 点数」", `/warn の入力候補と右クリックの選択肢に出ます(最大25個。点数を省くと既定の点数)`, input("list", { style: 2, value: templatesToText(cfg.templates), required: false, max: 3000 })),
    ],
  },
});

// ---------- 操作 ----------
export async function handlePanel(i, env, ctx) {
  if (!isAdmin(i)) return reply(NO_PERM);
  const gid = i.guild_id;
  const id = i.data.custom_id;
  const update = async (data) => json({ type: 7, data: await data });
  const cfg = await loadWc(env, gid);
  const save = (patch) => saveWc(env, gid, { ...cfg, ...patch });

  if (id === "warn_p:home") return update(warnPanel(env, gid));
  if (id === "warn_p:log") {
    const logChannelId = i.data.values?.[0] ?? null;
    await save({ logChannelId });
    return update(warnPanel(env, gid, logChannelId ? `✅ ログを <#${logChannelId}> に送ります。` : "ログの送信先を外しました(セキュリティログに送ります)。"));
  }
  if (id === "warn_p:roles") {
    const warnRoles = (i.data.values ?? []).slice(0, MAX_WARN_ROLES);
    await save({ warnRoles });
    return update(warnPanel(env, gid, warnRoles.length ? `✅ 警告できるのを ${warnRoles.map((r) => `<@&${r}>`).join(" ")} と管理者にしました。` : "警告できるのを「メンバーをタイムアウト」権限を持つ人と管理者に戻しました。"));
  }
  if (id === "warn_p:post" || id === "warn_p:dm") {
    const k = id === "warn_p:post" ? "post" : "dm";
    await save({ [k]: !cfg[k] });
    return update(warnPanel(env, gid));
  }

  if (id === "warn_p:text") return json(textModal(cfg));
  if (id === "warn_p:opts") return json(optsModal(cfg));
  if (id === "warn_p:tpl") return json(tplModal(cfg));

  if (id === "warn_p:text_s") {
    const m = Object.fromEntries((i.data.components ?? []).map((c) => [c.component?.custom_id, c.component?.value]));
    await save({ title: str(m.title) || cfg.title, body: str(m.body), color: str(m.color) || cfg.color });
    return update(warnPanel(env, gid, "✅ 警告文を保存しました。"));
  }
  if (id === "warn_p:opts_s") {
    const m = Object.fromEntries((i.data.components ?? []).map((c) => [c.component?.custom_id, c.component?.value]));
    const days = Math.floor(Number(str(m.days)));
    if (!Number.isFinite(days) || days < 0 || days > 3650) return update(warnPanel(env, gid, "⚠️ 有効期限は 0〜3650 の数字で入力してください。"));
    await save({ expireDays: days, defaultPoints: clampPoints(str(m.points), cfg.defaultPoints) });
    return update(warnPanel(env, gid, "✅ 有効期限・既定の重さを保存しました。"));
  }
  if (id === "warn_p:tpl_s") {
    const text = (i.data.components ?? []).find((c) => c.component?.custom_id === "list")?.component?.value;
    const templates = parseTemplates(text, cfg.defaultPoints);
    await save({ templates });
    return update(warnPanel(env, gid, `✅ テンプレートを${templates.length}件にしました。`));
  }

  // 異議申し立て
  const later = (work) => {
    ctx.waitUntil(
      (async () => {
        let note;
        try {
          note = await work();
        } catch (e) {
          console.error(e);
          note = `⚠️ 失敗しました(${e.message})`;
        }
        await editOriginal(i, await appealView(env, gid, note));
      })()
    );
    return json({ type: 6 });
  };
  const who = i.member.user.username;
  if (id === "warn_p:ap") return update(appealView(env, gid));
  if (id === "warn_p:aptoggle") {
    await save({ appeal: !cfg.appeal });
    return update(appealView(env, gid, !cfg.appeal ? (cfg.appealRoleId ? "✅ 異議申し立てをオンにしました(これからの警告文にボタンが付きます)。" : "⚠️ 申し立て中ロールを選ぶか作ると有効になります。") : "異議申し立てをオフにしました(送信済みのボタンも受け付けなくなります)。"));
  }
  if (id === "warn_p:aprole") {
    const appealRoleId = i.data.values?.[0] ?? null;
    if (appealRoleId && appealRoleId === gid) return update(appealView(env, gid, "⚠️ @everyone は選べません。"));
    await save({ appealRoleId });
    if (!appealRoleId) return update(appealView(env, gid, "申し立て中ロールを外しました(異議申し立ては無効になります)。"));
    return later(async () => `申し立て中ロールを <@&${appealRoleId}> にしました。\n${await runApplyRole(env, gid, appealRoleId, who)}`);
  }
  if (id === "warn_p:apcreate") {
    return later(async () => {
      const r = await dc(env, `/guilds/${gid}/roles`, {
        method: "POST",
        headers: { "X-Audit-Log-Reason": encodeURIComponent(`/secure panel(警告): 申し立て中ロールを作成 (${who})`) },
        body: JSON.stringify({ name: "申し立て中", permissions: "0", color: 0x99aab5, hoist: false, mentionable: false }),
      });
      if (!r.ok) return `⚠️ ロールを作れませんでした(${r.status})。botに「ロールの管理」権限があるか確認してください。`;
      const appealRoleId = (await r.json()).id;
      await saveWc(env, gid, { ...(await loadWc(env, gid)), appealRoleId, appeal: true });
      return `✅ 権限なしのロール <@&${appealRoleId}> を作り、異議申し立てをオンにしました。\n${await runApplyRole(env, gid, appealRoleId, who)}`;
    });
  }
  if (id === "warn_p:apperm") {
    if (!cfg.appealRoleId) return update(appealView(env, gid));
    return later(() => runApplyRole(env, gid, cfg.appealRoleId, who));
  }

  if (id === "warn_p:acts") return update(actionsView(env, gid));
  if (id === "warn_p:lv") return update(actionsView(env, gid, "", Number(i.data.values?.[0]) || null));
  if (id.startsWith("warn_p:act:")) {
    const lv = Number(id.slice("warn_p:act:".length));
    const v = i.data.values?.[0];
    if (!(lv >= 1 && lv <= MAX_LEVEL) || (v !== "none" && !actionOf(v))) return reply("未対応の操作です。");
    const steps = cfg.steps.filter((s) => s.at !== lv);
    if (v !== "none") steps.push({ at: lv, action: v });
    steps.sort((a, b) => a.at - b.at);
    await save({ steps });
    return update(actionsView(env, gid, v === "none" ? `Lv.${lv} の処分を外しました。` : `✅ Lv.${lv} で ${actionOf(v).label} にしました。`, lv));
  }

  if (id.startsWith("warn_p:list:")) return update(listView(env, gid, Math.max(0, Number(id.slice("warn_p:list:".length)) || 0)));
  if (id === "warn_p:user") {
    const uid = i.data.values?.[0];
    return update(uid ? userView(env, gid, uid) : listView(env, gid, 0));
  }
  if (id.startsWith("warn_p:undo:")) {
    const uid = id.slice("warn_p:undo:".length);
    const ids = (i.data.values ?? []).map(Number).filter((n) => n > 0);
    const n = await revokeAndLog(env, gid, uid, ids, i.member.user);
    return update(userView(env, gid, uid, n ? `↩️ ${n}件の警告を取り消しました(自動処分は元に戻していません)。` : "取り消せる警告はありませんでした(すでに取り消し済みの可能性)。"));
  }

  return reply("未対応の操作です。");
}

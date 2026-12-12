// /poll: リアクションで投票する。1人が選べる数(最大20)を決められ、最後に付けた n 個のリアクションだけが票になる(それ以前のものは bot が外す)
//   /poll create   … 締め切り・結果の表示・投票できるロール・締め切り時のメンション・選択肢以外のリアクションを外すか を選び、質問と選択肢(絵文字つき)をモーダルで入れる
//   /poll settings … 投票を作れる人(誰でも / 指定したロール / 「サーバーの管理」を持つ人だけ)。「サーバーの管理」を持つ人だけ変えられる
//   投票メッセージの「⚙️ 管理」(作成者と「サーバーの管理」を持つ人): 締め切る・再開・締め切りの変更・選択肢の追加と削除・途中結果
// 票は D1(store.js)。リアクションの処理は votes.js、毎分の cron は締め切りと、集計の表示の書き直し(1分に1回までにまとめる)
//
// custom_id: poll_new:<最大数>:<締め切り(36進数の ms。0 でなし)>:<結果>:<投票できるロール>:<メンション>:<外すか>(作成のモーダル)
//            poll_m:menu(投票メッセージの管理ボタン)/ poll_m:<操作>:<投票のメッセージID>(管理メニュー)/ poll_dl:<ID>・poll_add:<ID>(モーダル)
//            poll_s:…(設定パネル)
import { dc, send, editOriginal } from "../../lib/discord.js";
import { json, reply, canManage } from "../../lib/interactions.js";
import { label, textInput, modalValues, noteEmbed } from "../../lib/ui.js";
import { pokeGateway } from "../../lib/gateway.js";
import { loadPc, savePc, canCreate, WHO, MAX_ROLES } from "./config.js";
import { getPoll, insertPoll, setOptions, setDeadline, claimClose, reopen, deletePoll, duePolls, clearDirty, removeVotesOf, tally, purgeOld, RETENTION_DAYS } from "./store.js";
import { parseOptions, parseDeadline, pollMessage, resultLines, react, RESULTS, MAX_OPTIONS } from "./core.js";
import { onReaction } from "./votes.js";

export { command } from "./command.js";
export const prefix = "poll_";

const ID = /^\d{15,25}$/;
const MENTION_EVERYONE = 1n << 17n;
const RESULT_CODES = { live: "l", hidden: "h", reactions: "r" };
const RESULT_OF = Object.fromEntries(Object.entries(RESULT_CODES).map(([k, v]) => [v, k]));
const linkOf = (p) => `https://discord.com/channels/${p.guild_id}/${p.channel_id}/${p.message_id}`;
const mayMentionAll = (i) => (BigInt(i.member?.permissions ?? 0) & MENTION_EVERYONE) !== 0n;
const isOwnerOrStaff = (i, p) => p.creator === i.member?.user?.id || canManage(i);

// ---------- 表示の書き直し ----------
// 投票メッセージを書き直す。メッセージが消されていたら投票ごと消して false
async function refresh(env, p) {
  const t = p.status === "closed" || p.results === "live" ? await tally(env, p.message_id) : null;
  const r = await dc(env, `/channels/${p.channel_id}/messages/${p.message_id}`, { method: "PATCH", body: JSON.stringify(pollMessage(p, t)) });
  if (r.status === 404) {
    await deletePoll(env, p.message_id);
    return false;
  }
  return r.ok;
}

// 締め切る(cron・管理メニュー)。投票メッセージを結果の表示にし、同じチャンネルに結果を投稿してメンションする(Discord API 2回)
// 締め切ったら true(すでに締め切られていたら false)。Gateway への取り直しの依頼は呼び出し元がする
async function closePoll(env, p, by = null) {
  if (!(await claimClose(env, p.message_id))) return false;
  Object.assign(p, { status: "closed", closed_at: Date.now() });
  const t = await tally(env, p.message_id);
  const r = await dc(env, `/channels/${p.channel_id}/messages/${p.message_id}`, { method: "PATCH", body: JSON.stringify(pollMessage(p, t)) });
  if (r.status === 404) {
    await deletePoll(env, p.message_id);
    return true;
  }
  const [kind, id] = [p.notify?.[0], p.notify?.slice(1)];
  const mention = kind === "r" ? `<@&${id}>` : `<@${kind === "u" ? id : p.creator}>`;
  await send(env, p.channel_id, {
    content: `${mention} 投票「${p.question.slice(0, 100)}」を締め切りました${by ? `(${by})` : ""}。`,
    embeds: [{ title: `📊 結果: ${p.question}`.slice(0, 256), description: [...resultLines(p, t), "", `投票した人: **${t.voters}人**`].join("\n").slice(0, 4096), color: 0x57f287 }],
    message_reference: { message_id: p.message_id, fail_if_not_exists: false },
    allowed_mentions: kind === "r" ? { roles: [id] } : { users: [kind === "u" ? id : p.creator] },
  }).catch(() => null);
  return true;
}

// ---------- 作成 ----------
function createModal(spec) {
  return {
    type: 9,
    data: {
      custom_id: `poll_new:${spec.max}:${spec.closesAt ? spec.closesAt.toString(36) : 0}:${RESULT_CODES[spec.results]}:${spec.voters ?? 0}:${spec.notify ?? 0}:${spec.strip ? 1 : 0}`,
      title: "投票を作る",
      components: [
        label("質問", textInput("question", { max: 200 })),
        {
          type: 18,
          label: `選択肢(1行に1つ、最大${MAX_OPTIONS}個)`,
          description: "行の先頭に絵文字を書くと、その絵文字で投票します(例: 🍎 りんご / <:名前:ID> 文)。書かなければ 1️⃣ 2️⃣ … を割り当てます",
          component: { type: 4, custom_id: "options", style: 2, required: true, max_length: 2500 },
        },
        label("説明(任意)", textInput("description", { style: 2, required: false, max: 1000 })),
      ],
    },
  };
}

async function onCreateCommand(i, env) {
  const cfg = await loadPc(env, i.guild_id);
  if (!canCreate(i, cfg)) return reply("このサーバーでは、投票を作れる人が限られています(/poll settings で設定されています)。");
  const o = Object.fromEntries((i.data.options?.[0]?.options ?? []).map((x) => [x.name, x.value]));
  const d = parseDeadline(o.deadline);
  if (d.error) return reply(`⚠️ ${d.error}`);
  let notify = null;
  if (o.notify) {
    const role = i.data.resolved?.roles?.[o.notify];
    if (role) {
      // 誰でも作れるので、メンションできないロール・@everyone は「@everyone・全ロールにメンション」を持つ人だけ
      if (role.id === i.guild_id) return reply("⚠️ @everyone は選べません。ロールか人を選んでください。");
      if (!role.mentionable && !mayMentionAll(i)) return reply("⚠️ このロールをメンションする権限がありません。メンションできるロールか、人を選んでください。");
      notify = `r${role.id}`;
    } else notify = `u${o.notify}`;
  }
  return json(createModal({ max: o.max ?? 1, closesAt: d.at, results: o.results ?? "live", voters: o.voters ?? null, notify, strip: o.strip ?? true }));
}

async function onCreateModal(i, env, ctx) {
  const cfg = await loadPc(env, i.guild_id);
  if (!canCreate(i, cfg)) return reply("このサーバーでは、投票を作れる人が限られています。");
  const [, max, closes, rc, voters, notify, strip] = i.data.custom_id.split(":");
  const m = modalValues(i);
  const question = String(m.question ?? "").trim();
  const opts = parseOptions(m.options);
  if (!question) return reply("⚠️ 質問を入力してください。");
  if (opts.error) return reply(`⚠️ ${opts.error}\n\n入力した選択肢(コピーしてやり直せます):\n\`\`\`\n${String(m.options ?? "").slice(0, 1500)}\n\`\`\``);
  const p = {
    guild_id: i.guild_id,
    channel_id: i.channel_id,
    creator: i.member.user.id,
    question: question.slice(0, 200),
    description: String(m.description ?? "").trim().slice(0, 1000) || null,
    options: opts.options,
    max_choices: Math.min(MAX_OPTIONS, Math.max(1, Number(max) || 1)),
    closes_at: closes && closes !== "0" ? parseInt(closes, 36) : null,
    results: RESULT_OF[rc] ?? "live",
    voter_role: ID.test(voters) ? voters : null,
    notify: /^[ur]\d{15,25}$/.test(notify) ? notify : null,
    strip: strip !== "0",
    status: "open",
  };
  ctx.waitUntil(createPoll(i, env, p).catch((e) => editOriginal(i, `⚠️ 失敗しました(${e.message})`)));
  return json({ type: 5, data: { flags: 64 } });
}

// 投票メッセージを送り、D1 に記録して、選択肢のリアクションを付ける(Discord API 1 + 選択肢の数)
async function createPoll(i, env, p) {
  // メンションするロールを、作成の画面を出したときに確かめているが、念のためもう一度(メンションできないロールは作成者に置き換える)
  if (p.notify?.startsWith("r") && !mayMentionAll(i)) {
    const rr = await dc(env, `/guilds/${p.guild_id}/roles`);
    const role = rr.ok ? (await rr.json()).find((r) => r.id === p.notify.slice(1)) : null;
    if (!role?.mentionable) p.notify = null;
  }
  const r = await send(env, p.channel_id, pollMessage(p, p.results === "live" ? { counts: {}, voters: 0 } : null));
  if (!r.ok) return editOriginal(i, `⚠️ 投票を送れませんでした(${r.status})。このチャンネルでの、botの「メッセージを送信」「埋め込みリンク」権限を確認してください。`);
  p.message_id = (await r.json()).id;
  await insertPoll(env, p);
  const failed = [];
  for (const o of p.options) if (!(await react(env, p.channel_id, p.message_id, o.a, "PUT"))) failed.push(o.l);
  await editOriginal(
    i,
    `✅ 投票を作りました: ${linkOf(p)}${failed.length ? `\n⚠️ 次の絵文字を付けられませんでした: ${failed.join(" ")}(bot が使えない絵文字か、botの「リアクションの追加」「メッセージ履歴を読む」権限がありません。その選択肢は、投票する人が自分で付けると数えます)` : ""}`
  );
  await pokeGateway(env); // リアクションを転送してもらう一覧に加える
}

// ---------- 管理メニュー ----------
function menu(p, note = "") {
  const open = p.status === "open";
  const b = (op, text, style = 2, disabled = false) => ({ type: 2, style, custom_id: `poll_m:${op}:${p.message_id}`, label: text, disabled });
  return {
    flags: 64,
    content: `**${p.question.slice(0, 100)}** の管理(${open ? "受付中" : "締め切り済み"})${note ? `\n${note}` : ""}`.slice(0, 1900),
    components: [
      {
        type: 1,
        components: [
          open ? b("close", "⏹ 締め切る", 4) : b("reopen", "▶️ 再開する", 3),
          b("dl", open ? "⏰ 締め切りを変更" : "⏰ 締め切りを決めて再開"),
          b("add", "➕ 選択肢を追加", 2, p.options.length >= MAX_OPTIONS),
          b("peek", "📊 いまの集計"),
        ],
      },
      ...(p.options.length > 1
        ? [
            {
              type: 1,
              components: [
                {
                  type: 3,
                  custom_id: `poll_m:rm:${p.message_id}`,
                  placeholder: "🗑️ 選択肢を削除(その選択肢の票とリアクションも消えます)",
                  min_values: 1,
                  max_values: p.options.length - 1,
                  options: p.options.map((o) => ({ label: (o.t || o.l).slice(0, 100), value: o.k, ...(o.l.startsWith("<") ? { emoji: { id: o.k } } : { emoji: { name: o.l } }) })),
                },
              ],
            },
          ]
        : []),
    ],
    allowed_mentions: { parse: [] },
  };
}

const deadlineModal = (p) => ({
  type: 9,
  data: {
    custom_id: `poll_dl:${p.message_id}`,
    title: p.status === "open" ? "締め切りを変更" : "締め切りを決めて再開",
    components: [label("締め切り(例: 3h / 2d / 12/24 21:00。空ならなし)", textInput("deadline", { required: false, max: 30 }))],
  },
});
const addModal = (p) => ({
  type: 9,
  data: {
    custom_id: `poll_add:${p.message_id}`,
    title: "選択肢を追加",
    components: [
      {
        type: 18,
        label: `追加する選択肢(1行に1つ。合わせて${MAX_OPTIONS}個まで)`,
        description: "行の先頭に絵文字を書くと、その絵文字で投票します。書かなければ空いている 1️⃣ 2️⃣ … を割り当てます",
        component: { type: 4, custom_id: "options", style: 2, required: true, max_length: 2500 },
      },
    ],
  },
});

async function onManage(i, env, ctx) {
  const id = i.data.custom_id;
  // poll_m:<操作>:<ID> / poll_m:menu(投票メッセージのボタン)/ poll_dl:<ID>・poll_add:<ID>(モーダル)
  const parts = id.split(":");
  const kind = parts[0];
  const op = kind === "poll_m" ? parts[1] : null;
  const mid = op === "menu" ? i.message?.id : parts.at(-1);
  if (!ID.test(mid ?? "")) return reply("未対応の操作です。");
  const p = await getPoll(env, mid);
  if (!p) return reply(`この投票の記録がありません(締め切りから${RETENTION_DAYS}日たつと消えます)。`);
  if (!isOwnerOrStaff(i, p)) return reply("この投票を操作できるのは、作成者と「サーバーの管理」を持つ人だけです。");
  const who = i.member.user.username;
  // 管理メニュー(本人だけに見えるメッセージ)のボタン・モーダルから: 「考え中」で返し、終わったらメニューを書き換える
  const later = (work) => {
    ctx.waitUntil(work().then((note) => editOriginal(i, menu(p, note)), (e) => editOriginal(i, `⚠️ 失敗しました(${e.message})`)));
    return json({ type: 6 });
  };

  if (kind === "poll_m") {
    switch (op) {
      case "menu":
        return json({ type: 4, data: menu(p) });
      case "close":
        if (p.status !== "open") return json({ type: 7, data: menu(p, "すでに締め切られています。") });
        return later(async () => {
          const done = await closePoll(env, p, who);
          if (done) await pokeGateway(env);
          return done ? "⏹ 締め切りました。結果を投稿しました。" : "すでに締め切られています。";
        });
      case "reopen":
        if (p.status === "open") return json({ type: 7, data: menu(p, "すでに受付中です。") });
        return later(async () => {
          if (!(await reopen(env, p.message_id, null))) return "すでに受付中です。";
          Object.assign(p, { status: "open", closes_at: null, closed_at: null });
          await refresh(env, p);
          await pokeGateway(env);
          return "▶️ 再開しました(締め切りなし)。締め切りは「⏰ 締め切りを変更」で決められます。";
        });
      case "dl":
        return json(deadlineModal(p));
      case "add":
        if (p.options.length >= MAX_OPTIONS) return json({ type: 7, data: menu(p, `選択肢は${MAX_OPTIONS}個までです。`) });
        return json(addModal(p));
      case "peek": {
        const t = await tally(env, p.message_id);
        return json({ type: 7, data: menu(p, ["📊 いまの集計(あなたにだけ見えています)", ...resultLines(p, t), `投票した人: ${t.voters}人`].join("\n")) });
      }
      case "rm": {
        const keys = (i.data.values ?? []).filter((k) => p.options.some((o) => o.k === k));
        if (!keys.length || keys.length >= p.options.length) return json({ type: 7, data: menu(p, "⚠️ 選択肢は1つ以上残してください。") });
        return later(async () => {
          const removed = p.options.filter((o) => keys.includes(o.k));
          p.options = p.options.filter((o) => !keys.includes(o.k));
          await setOptions(env, p.message_id, p.options);
          await removeVotesOf(env, p.message_id, keys);
          for (const o of removed) await react(env, p.channel_id, p.message_id, o.a, "DELETE", "all");
          await refresh(env, p);
          return `🗑️ 削除しました: ${removed.map((o) => `${o.l} ${o.t}`).join(" / ")}(その選択肢の票とリアクションも消しました)`;
        });
      }
    }
  }
  if (kind === "poll_dl") {
    const d = parseDeadline(modalValues(i).deadline);
    if (d.error) return json({ type: 7, data: menu(p, `⚠️ ${d.error}`) });
    return later(async () => {
      if (p.status === "open") {
        await setDeadline(env, p.message_id, d.at);
        p.closes_at = d.at;
        await refresh(env, p);
        return `⏰ 締め切りを${d.at ? `<t:${Math.floor(d.at / 1000)}:f> に` : "なしに"}しました。`;
      }
      if (!(await reopen(env, p.message_id, d.at))) return "すでに受付中です。";
      Object.assign(p, { status: "open", closes_at: d.at, closed_at: null });
      await refresh(env, p);
      await pokeGateway(env);
      return `▶️ 再開しました(締め切り: ${d.at ? `<t:${Math.floor(d.at / 1000)}:f>` : "なし"})。`;
    });
  }
  if (kind === "poll_add") {
    const r = parseOptions(modalValues(i).options, p.options);
    if (r.error) return json({ type: 7, data: menu(p, `⚠️ ${r.error}`) });
    return later(async () => {
      p.options = [...p.options, ...r.options];
      await setOptions(env, p.message_id, p.options);
      const failed = [];
      for (const o of r.options) if (!(await react(env, p.channel_id, p.message_id, o.a, "PUT"))) failed.push(o.l);
      await refresh(env, p);
      return `➕ 追加しました: ${r.options.map((o) => `${o.l} ${o.t}`).join(" / ")}${failed.length ? `\n⚠️ 次の絵文字を付けられませんでした: ${failed.join(" ")}` : ""}`;
    });
  }
  return reply("未対応の操作です。");
}

// ---------- 設定(/poll settings) ----------
async function settingsPanel(env, gid, note = "", cfg = null) {
  cfg ??= await loadPc(env, gid);
  return {
    flags: 64,
    embeds: [
      {
        title: "📊 投票の設定",
        description: [`**投票を作れる人:** ${WHO[cfg.who]}`, ...(cfg.who === "roles" ? [`**ロール:** ${cfg.roles.length ? cfg.roles.map((r) => `<@&${r}>`).join(" ") : "未選択(「サーバーの管理」を持つ人だけ作れます)"}`] : []), "", "投票の締め切り・管理は、だれが作った投票でも「サーバーの管理」を持つ人が操作できます。"].join("\n"),
        color: 0x5865f2,
      },
      ...noteEmbed(note),
    ],
    components: [
      { type: 1, components: [{ type: 3, custom_id: "poll_s:who", placeholder: "投票を作れる人", options: Object.entries(WHO).map(([value, l]) => ({ label: `作れる人: ${l}`.slice(0, 100), value, default: value === cfg.who })) }] },
      ...(cfg.who === "roles"
        ? [{ type: 1, components: [{ type: 6, custom_id: "poll_s:roles", placeholder: "投票を作れるロール", min_values: 0, max_values: MAX_ROLES, ...(cfg.roles.length ? { default_values: cfg.roles.map((id) => ({ id, type: "role" })) } : {}) }] }]
        : []),
    ],
    allowed_mentions: { parse: [] },
  };
}

async function onSettings(i, env) {
  if (!canManage(i)) return reply("この操作には「サーバーの管理」権限が必要です。");
  const cfg = await loadPc(env, i.guild_id);
  const v = i.data.values ?? [];
  const next = i.data.custom_id === "poll_s:who" ? { ...cfg, who: WHO[v[0]] ? v[0] : "everyone" } : { ...cfg, roles: v.slice(0, MAX_ROLES) };
  if (JSON.stringify(next) !== JSON.stringify(cfg)) await savePc(env, i.guild_id, next);
  return json({ type: 7, data: await settingsPanel(env, i.guild_id, "保存しました。", next) });
}

// ---------- 入口 ----------
export async function handleCommand(i, env) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  const sub = i.data.options?.[0]?.name;
  if (sub === "create") return onCreateCommand(i, env);
  if (sub === "settings") {
    if (!canManage(i)) return reply("この操作には「サーバーの管理」権限が必要です。");
    return json({ type: 4, data: await settingsPanel(env, i.guild_id) });
  }
  return reply("未対応のコマンドです。");
}

export async function handleComponent(i, env, ctx) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  const id = i.data.custom_id ?? "";
  if (id.startsWith("poll_new:")) return onCreateModal(i, env, ctx);
  if (id.startsWith("poll_s:")) return onSettings(i, env);
  if (id.startsWith("poll_m:") || id.startsWith("poll_dl:") || id.startsWith("poll_add:")) return onManage(i, env, ctx);
  return reply("未対応の操作です。");
}

export async function handleGatewayEvent(event, env) {
  if (event.type === "REACTION_ADD" || event.type === "REACTION_REMOVE") return onReaction(event, env);
}

// 毎分: 締め切りを過ぎた投票を締め切り(2回)、票が変わった「集計中も表示」の投票を書き直す(1回)。1時間に1回、締め切りから30日たった投票を消す
export async function scheduled(env, budget) {
  const now = Date.now();
  if (new Date(now).getUTCMinutes() === 17) await purgeOld(env, now);
  if (budget.left < 1) return;
  const list = await duePolls(env, now, 5);
  let closed = false;
  for (const p of list) {
    if (p.closes_at && p.closes_at <= now) {
      if (budget.left < 2) break;
      budget.left -= 2;
      if (await closePoll(env, p)) closed = true;
    } else {
      if (budget.left < 1) break;
      budget.left--;
      await clearDirty(env, p.message_id); // 書き直している間の票は、次の分にもう一度
      await refresh(env, p);
    }
  }
  if (closed) await pokeGateway(env); // 締め切った投票のリアクションは、もう転送しなくてよい
}

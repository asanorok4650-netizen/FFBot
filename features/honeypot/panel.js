// ハニーポットの編集パネル(管理者のみ)。/secure panel(features/secure)の一覧のメニューから開く
//
// パネルの部品:
//   1. ハニーポットのチャンネル(最大5)  2. 処分  3. 処分しないロール(最大10)
//   4. [DM: オン/オフ] [投稿: 削除/残す] [カウンター: オン/オフ]
//   5. [✏️ 警告文] [📌 警告文を投稿・更新] [🔒 チャンネルの権限] [🎭 偽装] [← 一覧に戻る]
// 偽装の画面(honeypot_p:decoy): [名前の変更: オン/オフ] [投稿: オン/オフ] [🔄 今すぐ名前を変える] / 投稿の頻度 / [← ハニーポット]
// 警告文を投稿するときに、チャンネルの権限も自動設定する(誰でも自由に書き込める。config.js channelRules)
// 警告文は投稿したメッセージIDを D1 に覚えておき、文面・処分・カウンターを変えたら、そのメッセージを書き換える
import { dc, send, editOriginal } from "../../lib/discord.js";
import { json, reply, isAdmin } from "../../lib/interactions.js";
import { label, textInput, modalValues, str, noteEmbed } from "../../lib/ui.js";
import { direct } from "../../lib/memo.js";
import { pokeGateway } from "../../lib/gateway.js";
import { applyRules, rulesNote, toOverwrites } from "../../lib/special.js";
import { loadHc, saveHc, ACTIONS, actionOf, warningMessage, channelRules, RULES_TEXT, MAX_CHANNELS, DECOY_FREQS, freqOf } from "./config.js";
import { getPosts, setPost } from "./store.js";
import { decoyName, rename, renameMinute, chatMinutes, jst } from "./decoy.js";

const NO_PERM = "この操作には「管理者」権限が必要です。";
const C = (ids) => ids.map((id) => `<#${id}>`).join(" ");
const GATEWAY_NOTE = "ハニーポットは Gateway(Render)が動いている間だけ働きます(`/gateway check` で確認できます)。";
const NO_D1 = "⚠️ D1のマイグレーション(migrations/006-honeypot.sql)が未適用のため、カウンターと警告文の書き換えが使えません。";
const button = (custom_id, text, style = 2, disabled = false) => ({ type: 2, style, custom_id, label: text, disabled });
const toggle = (custom_id, text, on) => button(custom_id, text, on ? 1 : 2);
const decoySummary = (cfg) =>
  [cfg.decoyRename ? "名前を毎日変える" : "", cfg.decoyChat ? `投稿 ${freqOf(cfg.decoyFreq).label}` : ""].filter(Boolean).join(" / ") || "オフ";

// /secure panel の一覧に出す1行
export async function honeypotSummary(env, gid, once = direct) {
  const cfg = await once(loadHc, env, gid);
  if (!cfg.channels.length) return { ready: false, text: "⬜ 未導入(チャンネルが未設定)" };
  return { ready: true, text: `✅ 導入済み — ${C(cfg.channels)} / 処分 ${actionOf(cfg.action).label}` };
}

// ---------- パネルの見た目 ----------
export async function honeypotPanel(env, gid, note = "") {
  const [cfg, posts] = await Promise.all([loadHc(env, gid), getPosts(env, gid)]);
  const a = actionOf(cfg.action);
  const caught = posts ? cfg.channels.reduce((n, id) => n + (posts[id]?.caught ?? 0), 0) : null;
  const unposted = posts ? cfg.channels.filter((id) => !posts[id]?.message_id) : [];
  const lines = [
    `**チャンネル:** ${cfg.channels.length ? C(cfg.channels) : "未設定"}`,
    `**処分:** ${a.label}`,
    `**投稿:** ${cfg.deleteMessage ? "削除する" : "残す"}${!cfg.deleteMessage && a.kind === "ban" && a.sec ? "(ただし、BANの「直近の投稿も削除」で消えます)" : ""}`,
    `**処分しないロール:** ${cfg.exemptRoles.length ? cfg.exemptRoles.map((id) => `<@&${id}>`).join(" ") : "なし"}(管理者・「サーバーの管理」を持つ人・botは常に除外)`,
    `**処分の前のDM:** ${cfg.dm ? "送る" : "送らない"}`,
    `**チャンネルの権限:** ${RULES_TEXT}(警告文を投稿するときに設定)`,
    `**カウンター:** ${cfg.counter ? "表示する" : "表示しない"}${caught === null ? "" : `(これまでに捕まえた数: ${caught})`}`,
    `**偽装:** ${decoySummary(cfg)}(「🎭 偽装」で設定)`,
    ...(unposted.length ? ["", `📌 警告文をまだ投稿していないチャンネル: ${C(unposted)}`] : []),
    "",
    `※ ${GATEWAY_NOTE}`,
    ...(posts ? [] : [NO_D1]),
  ];
  const preview = warningMessage(cfg, caught ?? 0);
  return {
    embeds: [
      {
        title: `🍯 ハニーポット ${cfg.channels.length ? "✅" : "⬜"}`,
        description: lines.join("\n").slice(0, 4000),
        color: 0xf0b232,
        footer: { text: "下は警告文のプレビューです。文面・処分・カウンターを変えると、投稿済みの警告文も書き換えます。" },
      },
      { ...preview.embeds[0], footer: { text: cfg.counter ? `プレビュー(カウンター: 🍯 捕まえた数: ${caught ?? 0})` : "プレビュー" } },
      ...noteEmbed(note),
    ],
    components: [
      {
        type: 1,
        components: [
          {
            type: 8,
            custom_id: "honeypot_p:channels",
            placeholder: `🍯 ハニーポットにするチャンネル(最大${MAX_CHANNELS})`,
            min_values: 0,
            max_values: MAX_CHANNELS,
            channel_types: [0, 5],
            ...(cfg.channels.length ? { default_values: cfg.channels.map((id) => ({ id, type: "channel" })) } : {}),
          },
        ],
      },
      {
        type: 1,
        components: [{ type: 3, custom_id: "honeypot_p:action", placeholder: "処分", options: ACTIONS.map((x) => ({ label: x.label, value: x.value, default: x.value === cfg.action })) }],
      },
      {
        type: 1,
        components: [
          {
            type: 6,
            custom_id: "honeypot_p:exempt",
            placeholder: "🛟 処分しないロール(運営・信頼できるメンバーなど)",
            min_values: 0,
            max_values: 10,
            ...(cfg.exemptRoles.length ? { default_values: cfg.exemptRoles.map((id) => ({ id, type: "role" })) } : {}),
          },
        ],
      },
      {
        type: 1,
        components: [
          toggle("honeypot_p:dm", `✉️ DM: ${cfg.dm ? "オン" : "オフ"}`, cfg.dm),
          toggle("honeypot_p:delete", `🗑️ 投稿: ${cfg.deleteMessage ? "削除" : "残す"}`, cfg.deleteMessage),
          toggle("honeypot_p:counter", `🔢 カウンター: ${cfg.counter ? "オン" : "オフ"}`, cfg.counter),
        ],
      },
      {
        type: 1,
        components: [
          button("honeypot_p:edit", "✏️ 警告文"),
          button("honeypot_p:post", "📌 警告文を投稿・更新", 2, !cfg.channels.length),
          button("honeypot_p:perms", "🔒 チャンネルの権限", 2, !cfg.channels.length),
          button("honeypot_p:decoy", "🎭 偽装"),
          button("sc:home", "← 一覧に戻る"),
        ],
      },
    ],
    allowed_mentions: { parse: [] },
  };
}

// ---------- 偽装の画面 ----------
const hm = (min) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")}`;

export async function decoyPanel(env, gid, note = "", cfg = null) {
  cfg ??= await loadHc(env, gid);
  const { day, min } = jst();
  // 今日の予定(時刻はチャンネルと日付で決まる)。過ぎたものは表示しない
  const plan = cfg.channels.map((id) => {
    const r = renameMinute(id, day);
    const c = chatMinutes(id, day, freqOf(cfg.decoyFreq).n).filter((m) => m > min).sort((a, b) => a - b);
    return `<#${id}>: ${[cfg.decoyRename ? `名前の変更 ${r > min ? hm(r) : "済み"}` : "", cfg.decoyChat ? `投稿 ${c.length ? c.map(hm).join("・") : "今日はもうなし"}` : ""].filter(Boolean).join(" / ") || "—"}`;
  });
  const lines = [
    "ハニーポットのチャンネルを、ふつうに使われているチャンネルに見せかけます。",
    `**名前の変更:** ${cfg.decoyRename ? "オン" : "オフ"} — 1日1回、よくあるチャンネル名(例: 💬｜雑談、🎮ゲーム募集)に変えます`,
    `**投稿:** ${cfg.decoyChat ? `オン(${freqOf(cfg.decoyFreq).label})` : "オフ"} — 短い文を送り、数秒後に消します(通知は出しません)`,
    "",
    ...(cfg.channels.length && (cfg.decoyRename || cfg.decoyChat) ? ["**今日の予定(日本時間):**", ...plan, ""] : []),
    "⚠️ 名前がふつうのチャンネルらしくなるほど、メンバーがうっかり書き込む可能性も上がります。警告文とチャンネルの説明(トピック)は消さないでください。",
    "※ 名前の変更には、botの「チャンネルの管理」権限が必要です。",
  ];
  return {
    embeds: [{ title: "🎭 ハニーポット: 偽装", description: lines.join("\n").slice(0, 4000), color: 0xf0b232 }, ...noteEmbed(note)],
    components: [
      {
        type: 1,
        components: [
          toggle("honeypot_p:drename", `🏷️ 名前の変更: ${cfg.decoyRename ? "オン" : "オフ"}`, cfg.decoyRename),
          toggle("honeypot_p:dchat", `💬 投稿: ${cfg.decoyChat ? "オン" : "オフ"}`, cfg.decoyChat),
          button("honeypot_p:dnow", "🔄 今すぐ名前を変える", 2, !cfg.channels.length),
        ],
      },
      {
        type: 1,
        components: [{ type: 3, custom_id: "honeypot_p:dfreq", placeholder: "投稿の頻度", options: DECOY_FREQS.map((f) => ({ label: `投稿: ${f.label}`, value: f.value, default: f.value === cfg.decoyFreq })) }],
      },
      { type: 1, components: [button("honeypot_p:main", "← ハニーポット")] },
    ],
    allowed_mentions: { parse: [] },
  };
}

// 警告文を各チャンネルに出す。投稿済みのものは書き換え、まだないもの(消された・未投稿)は postNew のときだけ新しく投稿する。結果の文を返す
// 権限を設定して { note, permsChannels } を返す。force: 人の投稿があるチャンネルでも設定する
async function applyChannels(env, gid, cfg, who, force = false) {
  const notes = [];
  let permsChannels = cfg.permsChannels.filter((id) => cfg.channels.includes(id));
  // 2つ以上なら、チャンネルの今の権限は一覧から1回で取る(取れない・一覧にないチャンネルは、applyRules がチャンネルごとに取る)
  const byId = new Map();
  if (cfg.channels.length > 1) {
    const r = await dc(env, `/guilds/${gid}/channels`);
    if (r.ok) for (const c of await r.json()) byId.set(c.id, c);
  }
  for (const id of cfg.channels) {
    const res = await applyRules(env, id, channelRules(gid, env.DISCORD_APP_ID), `/secure panel(ハニーポット): チャンネルの権限 (${who})`, {
      force: force || permsChannels.includes(id),
      channel: byId.get(id) ?? null,
    });
    if (res.ok && !res.skipped && !permsChannels.includes(id)) permsChannels = [...permsChannels, id];
    notes.push(rulesNote(res, id, RULES_TEXT));
  }
  return { note: notes.join("\n"), permsChannels };
}

async function postWarnings(env, gid, cfg, { postNew = true } = {}) {
  const posts = await getPosts(env, gid);
  const made = [];
  const edited = [];
  const ng = [];
  const gone = [];
  for (const id of cfg.channels) {
    const p = posts?.[id];
    const body = warningMessage(cfg, p?.caught ?? 0);
    if (p?.message_id) {
      const r = await dc(env, `/channels/${id}/messages/${p.message_id}`, { method: "PATCH", body: JSON.stringify(body) });
      if (r.ok) {
        edited.push(id);
        continue;
      }
      if (r.status !== 404) {
        ng.push(id);
        continue;
      }
    }
    if (!postNew) {
      if (p?.message_id) gone.push(id);
      continue;
    }
    const r = await send(env, id, body);
    if (!r.ok) {
      ng.push(id);
      continue;
    }
    made.push(id);
    if (posts) await setPost(env, gid, id, (await r.json()).id);
  }
  return [
    made.length ? `✅ 警告文を投稿しました: ${C(made)}` : "",
    edited.length ? `✅ 投稿済みの警告文を書き換えました: ${C(edited)}` : "",
    gone.length ? `⚠️ 投稿済みの警告文が見つかりませんでした(削除された可能性): ${C(gone)}。「📌 警告文を投稿・更新」で投稿し直せます。` : "",
    ng.length ? `⚠️ 投稿・書き換えができませんでした: ${C(ng)}(botの「メッセージを送信」「埋め込みリンク」権限を確認してください)` : "",
    !posts && made.length ? NO_D1 : "",
  ]
    .filter(Boolean)
    .join("\n");
}

// ---------- おまかせ導入(/secure panel から) ----------
// チャンネル「🍯honeypot」を一番上に作って、警告文を投稿する(処分は既定の BAN・直近1時間の投稿も削除)
export async function setupHoneypot(i, env) {
  const gid = i.guild_id;
  const cfg = await loadHc(env, gid);
  let perms = `🔒 ${RULES_TEXT}ように設定しました。`;
  if (!cfg.channels.length) {
    const r = await dc(env, `/guilds/${gid}/channels`, {
      method: "POST",
      headers: { "X-Audit-Log-Reason": encodeURIComponent(`/secure panel(ハニーポット): 導入 (${i.member.user.username})`) },
      body: JSON.stringify({
        name: "🍯honeypot",
        type: 0,
        position: 0,
        topic: "荒らし・スパム対策用のチャンネルです。書き込まないでください。",
        permission_overwrites: toOverwrites(channelRules(gid, i.application_id)),
      }),
    });
    if (!r.ok) throw new Error(`チャンネルを作れませんでした(${r.status})。botに「チャンネルの管理」権限があるか確認してください`);
    cfg.channels = [(await r.json()).id];
    cfg.permsChannels = [...cfg.channels];
  } else {
    const a = await applyChannels(env, gid, cfg, i.member.user.username);
    cfg.permsChannels = a.permsChannels;
    perms = a.note;
  }
  if (await saveHc(env, gid, cfg)) await pokeGateway(env);
  return [`✅ ハニーポットのチャンネル ${C(cfg.channels)} を設定しました(処分: ${actionOf(cfg.action).label})。`, perms, await postWarnings(env, gid, cfg), `※ ${GATEWAY_NOTE}`].join("\n");
}

// ---------- 操作 ----------
const update = async (env, gid, note) => json({ type: 7, data: await honeypotPanel(env, gid, note) });

export async function handlePanel(i, env, ctx) {
  if (!isAdmin(i)) return reply(NO_PERM);
  const gid = i.guild_id;
  const id = i.data.custom_id;
  const v = i.data.values ?? [];
  const cfg = await loadHc(env, gid);
  // 保存する。rewrite: 投稿済みの警告文も書き換える(時間がかかるので、先に「変更なし」で応答して、あとからパネルを書き換える)
  // decoy: 偽装の画面を出し直す
  const set = async (patch, note = "", { rewrite = false, decoy = false } = {}) => {
    const next = { ...cfg, ...patch };
    if (await saveHc(env, gid, next)) ctx.waitUntil(pokeGateway(env)); // 対象チャンネルの変更をすぐGatewayに伝える
    if (decoy) return json({ type: 7, data: await decoyPanel(env, gid, note, next) });
    if (!rewrite) return update(env, gid, note);
    ctx.waitUntil(
      (async () => {
        const done = await postWarnings(env, gid, next, { postNew: false });
        await editOriginal(i, await honeypotPanel(env, gid, [note, done].filter(Boolean).join("\n")));
      })()
    );
    return json({ type: 6 });
  };

  switch (id) {
    case "honeypot_p:channels":
      return set({ channels: v.slice(0, MAX_CHANNELS) }, v.length ? "「📌 警告文を投稿・更新」で、まだのチャンネルに警告文を送ってください。" : "");
    case "honeypot_p:action":
      return set({ action: actionOf(v[0]).value }, "", { rewrite: true });
    case "honeypot_p:exempt":
      return set({ exemptRoles: v });
    case "honeypot_p:dm":
      return set({ dm: !cfg.dm });
    case "honeypot_p:delete":
      // 「処分しない」のときは警告文の {action} が変わるので書き換える
      return set({ deleteMessage: !cfg.deleteMessage }, "", { rewrite: actionOf(cfg.action).kind === "delete" });
    case "honeypot_p:counter":
      return set({ counter: !cfg.counter }, "", { rewrite: true });
    case "honeypot_p:edit":
      return json({
        type: 9,
        data: {
          custom_id: "honeypot_m:edit",
          title: "警告文",
          components: [
            label("タイトル", textInput("title", { value: cfg.warningTitle, max: 256 })),
            label("本文({action} は処分の名前になります)", textInput("warning", { style: 2, value: cfg.warning, max: 1500 })),
          ],
        },
      });
    case "honeypot_m:edit": {
      const m = modalValues(i);
      return set({ warningTitle: str(m.title) || cfg.warningTitle, warning: str(m.warning) || cfg.warning }, "保存しました。", { rewrite: true });
    }
    case "honeypot_p:main":
      return update(env, gid, "");
    case "honeypot_p:decoy":
      return json({ type: 7, data: await decoyPanel(env, gid, "", cfg) });
    case "honeypot_p:drename":
      return set({ decoyRename: !cfg.decoyRename }, cfg.decoyRename ? "名前の変更をオフにしました(今の名前のままになります)。" : "✅ 名前の変更をオンにしました。すぐ変えるなら「🔄 今すぐ名前を変える」を押してください。", { decoy: true });
    case "honeypot_p:dchat":
      return set({ decoyChat: !cfg.decoyChat }, cfg.decoyChat ? "投稿をオフにしました。" : "✅ 投稿をオンにしました。", { decoy: true });
    case "honeypot_p:dfreq":
      return set({ decoyFreq: freqOf(v[0]).value }, "", { decoy: true });
    case "honeypot_p:dnow": {
      if (!cfg.channels.length) return json({ type: 7, data: await decoyPanel(env, gid, "⚠️ 先にチャンネルを選んでください。", cfg) });
      const who = i.member.user.username;
      ctx.waitUntil(
        (async () => {
          const out = [];
          for (const ch of cfg.channels) {
            const name = decoyName(Math.floor(Math.random() * 2 ** 32));
            const r = await rename(env, ch, name, `/secure panel(ハニーポット): 偽装の名前に変更 (${who})`).catch(() => null);
            out.push(
              r?.ok
                ? `✅ <#${ch}> → ${name}`
                : `⚠️ <#${ch}> の名前を変えられませんでした(${r?.status ?? "エラー"})${r?.status === 429 ? "。Discord の制限(10分に2回)です。しばらく待ってください" : "。botの「チャンネルの管理」権限を確認してください"}`
            );
          }
          await editOriginal(i, await decoyPanel(env, gid, out.join("\n"), cfg));
        })().catch((e) => console.error(e))
      );
      return json({ type: 6 });
    }
    case "honeypot_p:post":
    case "honeypot_p:perms": {
      if (!cfg.channels.length) return update(env, gid, "⚠️ 先にチャンネルを選んでください。");
      // 📌 は権限の設定(人の投稿があるチャンネルは除く)+ 警告文、🔒 は権限だけ(人の投稿があっても設定する)
      const post = id === "honeypot_p:post";
      ctx.waitUntil(
        (async () => {
          const a = await applyChannels(env, gid, cfg, i.member.user.username, !post);
          await saveHc(env, gid, { ...cfg, permsChannels: a.permsChannels });
          const note = [a.note, post ? await postWarnings(env, gid, cfg) : ""].filter(Boolean).join("\n");
          await editOriginal(i, await honeypotPanel(env, gid, note));
        })()
      );
      return json({ type: 6 });
    }
    default:
      return reply("未対応の操作です。");
  }
}

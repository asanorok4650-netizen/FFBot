// /secure lockdown の編集パネル(管理者のみ)。/secure panel(features/secure)の一覧からも開く
// 開始・解除は影響が大きいので、表示したコードを入力する確認画面(モーダル)を挟む
//
// パネルの部品:
//   1. 追加で止めるもの(スレッドの作成・リアクション・ボイスの接続。送信は常に止める)
//   2. 対象のカテゴリ(未選択ならすべてのチャンネル)  3. 除外するチャンネル・カテゴリ
//   4. [🚨 開始 / 🔓 解除] [お知らせ: オン/オフ] [お知らせの文面] [🔄 更新] [← 一覧に戻る]
// custom_id: lockdown_p:…(操作)/ lockdown_m:…(文面のモーダル)/ lockdown_c:<lock|unlock>:<期限>:<署名>(確認画面)
import { dc, editOriginal } from "../../lib/discord.js";
import { json, reply, isAdmin } from "../../lib/interactions.js";
import { label, textInput, modalValues, str, noteEmbed } from "../../lib/ui.js";
import { sign, randomCode, normalize, expOf, expired } from "../../lib/challenge.js";
import { fmt } from "../../lib/page.js";
import { secureLog } from "../secure/store.js";
import { loadLc, saveLc, EXTRAS, bitsOf, describeBits, targetsOf } from "./config.js";
import { getState, counts, beginLock, beginUnlock } from "./store.js";
import { step } from "./core.js";

const NO_PERM = "この操作には「管理者」権限が必要です。";
const CONFIRM_MS = 3 * 60_000;
const FIRST_STEP = 40; // 操作した直後に処理するときに使うDiscord APIの回数(残りはcronが毎分続ける)
const C = (ids) => ids.map((id) => `<#${id}>`).join(" ");

const STATUS = {
  idle: "🟢 通常",
  locking: "⏳ ロックの処理中",
  locked: "🔴 ロックダウン中",
  unlocking: "⏳ 解除の処理中",
};

// /secure panel の一覧に出す1行(導入作業はいらない)
export async function lockdownSummary(env, gid) {
  let st;
  try {
    st = await getState(env, gid);
  } catch (e) {
    // D1のテーブルがまだない(マイグレーション未適用)ときも、一覧そのものは表示できるようにする
    console.error(`lockdown: ${e.message}`);
    return { ready: false, text: "⚠️ 使えません(D1のマイグレーション 005-lockdown.sql が未適用の可能性があります)" };
  }
  return { ready: true, text: `${STATUS[st.status] ?? st.status}${st.status === "idle" ? " — 開始は編集パネルから" : `(${fmt(st.started_at)} 開始)`}` };
}

// ---------- パネルの見た目 ----------
export async function lockdownPanel(env, gid, note = "") {
  const [cfg, st] = await Promise.all([loadLc(env, gid), getState(env, gid)]);
  const busy = st.status !== "idle";
  const c = busy ? await counts(env, gid) : {};
  const total = Object.values(c).reduce((a, b) => a + b, 0);

  const lines = [`**状態:** ${STATUS[st.status] ?? st.status}`];
  if (busy) {
    lines.push(`開始 ${fmt(st.started_at)}${st.actor ? `(<@${st.actor}>)` : ""}${st.reason ? ` 理由: ${st.reason}` : ""}`);
    lines.push(`止めている権限: ${describeBits(BigInt(st.bits))}`);
    if (st.status === "locking") lines.push(`進捗: ${c.locked ?? 0} / ${total - (c.skipped ?? 0)} チャンネル(残りは1分ごとに自動で進みます)`);
    if (st.status === "unlocking") lines.push(`進捗: ${c.restored ?? 0} / ${(c.locked ?? 0) + (c.restored ?? 0) + (c.stuck ?? 0)} チャンネル(残りは1分ごとに自動で進みます)`);
    if (st.status === "locked") lines.push(`ロックしたチャンネル: ${c.locked ?? 0}件`);
    if (c.failed) lines.push(`⚠️ ロックできなかった: ${c.failed}件`);
    if (c.stuck) lines.push(`⚠️ 元に戻せなかった: ${c.stuck}件`);
    lines.push("");
  }
  lines.push(
    `**止めるもの:** ${describeBits(bitsOf(cfg))}`,
    `**対象:** ${cfg.categories.length ? `カテゴリ ${C(cfg.categories)} の中のチャンネル` : "すべてのチャンネル"}`,
    `**除外:** ${cfg.exempt.length ? C(cfg.exempt) : "なし"}`,
    `**お知らせ:** ${cfg.announce ? "各チャンネルに投稿する" : "投稿しない"}`,
    "",
    "解除すると、ロックで止めた権限だけをロック前の状態に戻します(ロック中に変えたほかの権限はそのまま)。"
  );

  const button = (custom_id, text, style = 2, disabled = false) => ({ type: 2, style, custom_id, label: text, disabled });
  const main =
    st.status === "idle"
      ? button("lockdown_p:lock", "🚨 ロックダウン開始", 4)
      : button("lockdown_p:unlock", st.status === "unlocking" ? "🔓 解除の処理中" : "🔓 ロックダウン解除", 3, st.status === "unlocking");
  return {
    embeds: [
      { title: `🚨 ロックダウン ${STATUS[st.status]?.split(" ")[0] ?? ""}`, description: lines.join("\n"), color: busy ? 0xed4245 : 0x57f287, footer: { text: "設定の変更は、次に開始するときから反映されます。" } },
      ...noteEmbed(note),
    ],
    components: [
      {
        type: 1,
        components: [
          {
            type: 3,
            custom_id: "lockdown_p:extras",
            placeholder: "送信に加えて止めるもの(送信は常に止めます)",
            min_values: 0,
            max_values: Object.keys(EXTRAS).length,
            options: Object.entries(EXTRAS).map(([value, e]) => ({ label: e.label, value, description: e.description, default: cfg.extras.includes(value) })),
          },
        ],
      },
      {
        type: 1,
        components: [
          {
            type: 8,
            custom_id: "lockdown_p:cats",
            placeholder: "📁 対象のカテゴリ(未選択ならすべてのチャンネル)",
            min_values: 0,
            max_values: 10,
            channel_types: [4],
            ...(cfg.categories.length ? { default_values: cfg.categories.map((id) => ({ id, type: "channel" })) } : {}),
          },
        ],
      },
      {
        type: 1,
        components: [
          {
            type: 8,
            custom_id: "lockdown_p:exempt",
            placeholder: "🛟 除外するチャンネル・カテゴリ(お知らせ・運営用など)",
            min_values: 0,
            max_values: 10,
            channel_types: [0, 2, 4, 5, 13, 15, 16],
            ...(cfg.exempt.length ? { default_values: cfg.exempt.map((id) => ({ id, type: "channel" })) } : {}),
          },
        ],
      },
      {
        type: 1,
        components: [
          main,
          button("lockdown_p:announce", `📢 お知らせ: ${cfg.announce ? "オン" : "オフ"}`, cfg.announce ? 1 : 2),
          button("lockdown_p:edit", "✏️ お知らせの文面"),
          button("lockdown_p:refresh", "🔄 更新"),
          button("sc:home", "← 一覧に戻る"),
        ],
      },
    ],
    allowed_mentions: { parse: [] },
  };
}

// ---------- 確認画面 ----------
async function confirmModal(env, i, action, title, extra = []) {
  const code = randomCode(5);
  const exp = expOf(CONFIRM_MS);
  const sig = await sign(env, "lockdown", `${i.guild_id}:${i.member.user.id}:${action}:${exp}:${code}`);
  return json({
    type: 9,
    data: {
      custom_id: `lockdown_c:${action}:${exp}:${sig}`,
      title: title.slice(0, 45),
      components: [label(`確認のため次のコードを入力: ${code}`, textInput("code", { max: 10 })), ...extra],
    },
  });
}

// 確認画面の送信を照合する。正しければ null、違えば理由
async function checkConfirm(env, i) {
  const [, action, exp, sig] = i.data.custom_id.split(":");
  if (!sig || expired(exp)) return { error: "⚠️ 確認画面の期限が切れました。もう一度ボタンを押してください。" };
  const code = normalize(modalValues(i).code);
  const ok = (await sign(env, "lockdown", `${i.guild_id}:${i.member.user.id}:${action}:${exp}:${code}`)) === sig;
  return ok ? { action } : { error: "⚠️ コードが違います。もう一度ボタンを押してください(何も変更していません)。" };
}

// ---------- 開始・解除 ----------
async function startLock(i, env, reason) {
  const gid = i.guild_id;
  const cfg = await loadLc(env, gid);
  const r = await dc(env, `/guilds/${gid}/channels`);
  if (!r.ok) return `⚠️ チャンネル一覧を取得できませんでした(${r.status})。`;
  const targets = targetsOf(cfg, await r.json());
  if (!targets.length) return "⚠️ 対象のチャンネルがありません。対象のカテゴリ・除外の設定を確認してください。";
  const bits = bitsOf(cfg);
  const rows = targets.map((c) => {
    const ow = c.permission_overwrites?.find((o) => o.id === gid);
    return { id: c.id, hadOw: Boolean(ow), allow: ow?.allow ?? "0", deny: ow?.deny ?? "0" };
  });
  if (!(await beginLock(env, gid, { bits, announce: cfg.announce, reason, actor: i.member.user.id, rows }))) {
    return "⚠️ すでにロックダウン中か、処理中です。";
  }
  await secureLog(env, gid, {
    title: "🚨 ロックダウン開始",
    description: [`実行: <@${i.member.user.id}>`, reason ? `理由: ${reason}` : "", `止める権限: ${describeBits(bits)}`, `対象: ${targets.length}チャンネル`].filter(Boolean).join("\n"),
    color: 0xed4245,
  });
  await step(env, gid, FIRST_STEP);
  return `🚨 ロックダウンを開始しました(対象 ${targets.length}チャンネル)。`;
}

async function startUnlock(i, env) {
  const gid = i.guild_id;
  if (!(await beginUnlock(env, gid, i.member.user.id))) return "⚠️ ロックダウン中ではありません。";
  await secureLog(env, gid, { title: "🔓 ロックダウン解除", description: `実行: <@${i.member.user.id}>`, color: 0x57f287 });
  await step(env, gid, FIRST_STEP);
  return "🔓 解除を始めました。";
}

// ---------- 操作 ----------
const update = async (env, gid, note) => json({ type: 7, data: await lockdownPanel(env, gid, note) });

export async function handlePanel(i, env, ctx) {
  if (!isAdmin(i)) return reply(NO_PERM);
  const gid = i.guild_id;
  const id = i.data.custom_id;
  const v = i.data.values ?? [];

  if (id.startsWith("lockdown_c:")) {
    const res = await checkConfirm(env, i);
    if (res.error) return update(env, gid, res.error);
    const reason = str(modalValues(i).reason).slice(0, 200) || null;
    // チャンネルの書き換えに時間がかかるので、先に「変更なし」で応答して、あとからパネルを書き換える
    ctx.waitUntil(
      (async () => {
        let note;
        try {
          note = res.action === "lock" ? await startLock(i, env, reason) : await startUnlock(i, env);
        } catch (e) {
          console.error(e);
          note = `⚠️ 失敗しました(${e.message})`;
        }
        await editOriginal(i, await lockdownPanel(env, gid, note));
      })()
    );
    return json({ type: 6 });
  }

  const cfg = await loadLc(env, gid);
  const set = async (patch, note = "") => {
    await saveLc(env, gid, { ...cfg, ...patch });
    return update(env, gid, note);
  };

  switch (id) {
    case "lockdown_p:extras":
      return set({ extras: v.filter((k) => EXTRAS[k]) });
    case "lockdown_p:cats":
      return set({ categories: v });
    case "lockdown_p:exempt":
      return set({ exempt: v });
    case "lockdown_p:announce":
      return set({ announce: !cfg.announce });
    case "lockdown_p:refresh":
      return update(env, gid);
    case "lockdown_p:edit":
      return json({
        type: 9,
        data: {
          custom_id: "lockdown_m:edit",
          title: "お知らせの文面",
          components: [
            label("ロックダウン開始時(理由は自動で付きます)", textInput("lock", { style: 2, value: cfg.lockMessage, max: 1000 })),
            label("解除時", textInput("unlock", { style: 2, value: cfg.unlockMessage, max: 1000 })),
          ],
        },
      });
    case "lockdown_m:edit": {
      const m = modalValues(i);
      return set({ lockMessage: str(m.lock) || cfg.lockMessage, unlockMessage: str(m.unlock) || cfg.unlockMessage }, "保存しました。");
    }

    case "lockdown_p:lock": {
      if ((await getState(env, gid)).status !== "idle") return update(env, gid, "⚠️ すでにロックダウン中か、処理中です。");
      // 対象の数を確認画面に出す
      const r = await dc(env, `/guilds/${gid}/channels`);
      const n = r.ok ? targetsOf(cfg, await r.json()).length : null;
      if (n === 0) return update(env, gid, "⚠️ 対象のチャンネルがありません。対象のカテゴリ・除外の設定を確認してください。");
      return confirmModal(env, i, "lock", `ロックダウン開始${n ? `(${n}チャンネル)` : ""}`, [
        label("理由(任意。お知らせとログに載ります)", textInput("reason", { required: false, max: 200 })),
      ]);
    }
    case "lockdown_p:unlock": {
      const s = (await getState(env, gid)).status;
      if (s !== "locked" && s !== "locking") return update(env, gid, "⚠️ ロックダウン中ではありません。");
      return confirmModal(env, i, "unlock", "ロックダウン解除");
    }
    default:
      return reply("未対応の操作です。");
  }
}

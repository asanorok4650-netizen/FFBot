// Anti-Join Raid の対応(Gateway から転送された JOIN_RAID / JOIN_RAID_MORE と、ログのボタン)
// 参加の Heat の計算は Gateway(Render)のメモリで行う(features/joingate/rules.js)。Worker に届くのは、ラインを超えたときと、その後の参加のまとめだけ
//   JOIN_RAID      → 選んだ対応(招待の一時停止・認証パネルの一時停止)を行い、ログを送り、対応中の状態(state.js)を KV に置く
//                    Discord APIは 送信1 + 招待の一時停止2。すでに対応中なら JOIN_RAID_MORE と同じく追記する
//   JOIN_RAID_MORE → ログのメッセージに参加者を追記する(読んで書き直すので2回)。参加者のIDは保存しない
// ログのボタン(管理者のみ): jr_b:end(対応を終えて元に戻す)/ jr_b:invites・jr_b:verify(ログだけのときに、あとから対応する)
//   終えるときは押されたログをそのまま使う(読み直さない)。認証パネルの一時停止は Discord API を使わず、その場でログを書き換えて応答する
// 行った対応も追記するログもないレイドは、KV に書かない
import { dc, send, editOriginal } from "../../lib/discord.js";
import { json, reply, isAdmin } from "../../lib/interactions.js";
import { loadSecure } from "../secure/store.js";
import { raidPartsText } from "../joingate/rules.js";
import { loadJr, responseOf, durationLabel } from "./config.js";
import { loadActive, saveActive, clearActive, setInvitesPaused } from "./state.js";

const SOURCE = "Anti-Join Raid";
const ID = /^\d{15,25}$/;
const COLOR = 0x3498db;
const LIST_MAX = 3900;
const LOG_ONLY = "ログだけ(下のボタンで、あとから対応できます)";

const ids = (list) => (Array.isArray(list) ? list.filter((x) => ID.test(x ?? "")) : []);
const ts = (ms) => `<t:${Math.floor(ms / 1000)}:t>(<t:${Math.floor(ms / 1000)}:R>)`;

// 対応を1つ行う。結果の文を返す
async function apply(env, gid, kind, until, who) {
  if (kind === "invites") {
    const failed = await setInvitesPaused(env, gid, until, `${SOURCE}: 大量参加への対応${who ? ` (${who})` : ""}`);
    return failed ? `⚠️ 招待を一時停止できませんでした(${failed})。botの「サーバーの管理」権限を確認してください` : "🔗 招待を一時停止";
  }
  if (kind === "verify") return "🔐 認証パネルを一時停止";
  return "";
}

function buttons(did) {
  return [
    {
      type: 1,
      components: [
        { type: 2, style: 4, custom_id: "jr_b:end", label: "⏹ 対応を終えて元に戻す" },
        ...(!did.includes("invites") ? [{ type: 2, style: 2, custom_id: "jr_b:invites", label: "🔗 招待も一時停止" }] : []),
        ...(!did.includes("verify") ? [{ type: 2, style: 2, custom_id: "jr_b:verify", label: "🔐 認証パネルも一時停止" }] : []),
      ],
    },
  ];
}

// 参加した人の一覧(2つ目の埋め込み)に追記する
function appendUsers(embed, users, count) {
  let text = embed?.description ?? "";
  let over = Number(embed?.footer?.text?.match(/ほか (\d+)人/)?.[1] ?? 0);
  for (const id of users) {
    const add = `${text ? " " : ""}<@${id}>`;
    if (text.length + add.length > LIST_MAX) over++;
    else text += add;
  }
  over += Math.max(0, count - users.length);
  return { title: "参加した人", description: text || "(なし)", color: COLOR, ...(over ? { footer: { text: `載せきれなかった人: ほか ${over}人` } } : {}) };
}

// ふだんとの比較の行(Gateway が送ったときだけ。古い Gateway は送らない)
function baseText(b) {
  const n = (x) => Math.round((Number(x) || 0) * 100) / 100;
  if (!b || !Number.isFinite(Number(b.cur))) return [];
  const z = n(b.z);
  return [`**ふだんとの比較:** 直近1分に **${Math.round(Number(b.cur))}人**(ふだんは1分あたり 平均 ${n(b.mean)}人・標準偏差 ${n(b.sd)}。平均より ${z >= n(b.sigma) ? `**${z}σ**` : `${z}σ`} 多い)`];
}

const countOf = (embed) => Number(embed?.fields?.find((f) => f.name === "参加した数")?.value?.match(/\d+/)?.[0] ?? 0);
const withCount = (embed, n) => ({ ...embed, fields: [...(embed.fields ?? []).filter((f) => f.name !== "参加した数"), { name: "参加した数", value: `${n}人`, inline: true }] });

// event: { type: "JOIN_RAID", guild_id, heat, line, parts: { 要素: 点 }, users: [直近の参加者], count }
export async function handleRaid(event, env) {
  const gid = event.guild_id;
  if (!ID.test(gid ?? "")) return;
  const cfg = await loadJr(env, gid);
  if (!cfg.enabled) return;
  const active = await loadActive(env, gid);
  if (active) return handleMore(event, env, active); // すでに対応中(Gateway の再起動のあとなど)

  const at = Date.now();
  const until = at + cfg.durationMin * 60_000;
  const did = [];
  const results = [];
  for (const kind of cfg.responses) {
    const r = await apply(env, gid, kind, until);
    results.push(r);
    if (!r.startsWith("⚠️")) did.push(kind);
  }
  const users = ids(event.users).slice(0, 25);
  const count = Math.max(users.length, Math.round(Number(event.count) || 0));
  const main = withCount(
    {
      title: "🌊 Anti-Join Raid: 大量参加を検知",
      description: [
        `短い間に参加が集中し、参加の Heat が **${Math.round(Number(event.heat) || 0)}**(ライン ${Math.round(Number(event.line) || 0)})になりました。`,
        `**内訳:** ${raidPartsText(event.parts)}`,
        ...baseText(event.base),
        `**対応:** ${results.length ? results.join(" / ") : LOG_ONLY}`,
        `**対応を続ける時間:** ${durationLabel(cfg.durationMin)}(${ts(until)}まで。下のボタンで早めに終えられます)`,
        "",
        "このあと参加した人は、下の一覧に追記します(対応を続ける間)。",
      ].join("\n"),
      color: COLOR,
      timestamp: new Date(at).toISOString(),
    },
    count
  );
  const embeds = [main, appendUsers(null, users, count)];

  const ch = cfg.logChannelId ?? (await loadSecure(env, gid)).logChannelId;
  let log = null;
  if (ch) {
    const r = await send(env, ch, { embeds, components: buttons(did), allowed_mentions: { parse: [] } }).catch(() => null);
    if (r?.ok) log = { c: ch, m: (await r.json()).id };
    else console.warn(`joinraid: guild ${gid} のログを送れませんでした (${r?.status ?? "エラー"})`);
  }
  // 行った対応も追記するログもなければ、覚えておくことがない(KV に書かない)
  if (did.length || log) await saveActive(env, gid, { at, until, did, log });
}

// event: { type: "JOIN_RAID_MORE", guild_id, users: [参加者 最大25], count(この間の参加の数) }
// active: 読み込み済みの対応中の状態(handleRaid から)
export async function handleMore(event, env, active = null) {
  const gid = event.guild_id;
  if (!ID.test(gid ?? "")) return;
  const a = active ?? (await loadActive(env, gid));
  if (!a?.log) return;
  const users = ids(event.users).slice(0, 25);
  const count = Math.max(users.length, Math.round(Number(event.count) || 0));
  if (!count) return;
  const mr = await dc(env, `/channels/${a.log.c}/messages/${a.log.m}`);
  if (!mr.ok) return;
  const msg = await mr.json();
  const [main, list] = msg.embeds ?? [];
  if (!main) return;
  await dc(env, `/channels/${a.log.c}/messages/${a.log.m}`, {
    method: "PATCH",
    body: JSON.stringify({ embeds: [withCount(main, countOf(main) + count), appendUsers(list, users, count)], allowed_mentions: { parse: [] } }),
  });
}

// 対応を終えて元に戻す(パネル・ログのボタン)。終えたら文を返す
// logMsg: ログのボタンから呼ぶときの、そのログのメッセージ(読み直さずに済む)
export async function endRaid(env, gid, who, logMsg = null) {
  const a = await loadActive(env, gid);
  if (!a) return "いまは対応中ではありません(時間がたって、すでに終わっています)。";
  await clearActive(env, gid);
  const notes = [];
  if (a.did.includes("invites")) {
    const failed = await setInvitesPaused(env, gid, null, `${SOURCE}: 対応を終了 (${who})`);
    notes.push(failed ? `⚠️ 招待の一時停止を解除できませんでした(${failed})。サーバー設定から解除してください。` : "招待の一時停止を解除しました。");
  }
  if (a.did.includes("verify")) notes.push("認証パネルを再開しました。");
  if (a.log) {
    const mr = logMsg?.id === a.log.m ? null : await dc(env, `/channels/${a.log.c}/messages/${a.log.m}`);
    if (!mr || mr.ok) {
      const [main, list] = (mr ? await mr.json() : logMsg).embeds ?? [];
      if (main)
        await dc(env, `/channels/${a.log.c}/messages/${a.log.m}`, {
          method: "PATCH",
          body: JSON.stringify({ embeds: [{ ...main, title: "🌊 Anti-Join Raid: 大量参加(対応を終了)", footer: { text: `${who} が対応を終えました` } }, ...(list ? [list] : [])], components: [], allowed_mentions: { parse: [] } }),
        });
    }
  }
  return ["対応を終えました。", ...notes].join("\n");
}

// ログのボタン(管理者のみ)
export async function handleLogButton(i, env, ctx) {
  if (!isAdmin(i)) return reply("この操作には「管理者」権限が必要です。");
  const gid = i.guild_id;
  const kind = i.data.custom_id.slice("jr_b:".length);
  const who = i.member.user.username;
  if (kind === "end") {
    ctx.waitUntil(endRaid(env, gid, who, i.message).then((msg) => editOriginal(i, msg), (e) => editOriginal(i, `⚠️ 失敗しました(${e.message})`)));
    return json({ type: 5, data: { flags: 64 } });
  }
  if (!responseOf(kind)) return reply("未対応の操作です。");
  const a = await loadActive(env, gid);
  if (!a) return reply("いまは対応中ではありません(時間がたって、すでに終わっています)。");
  if (a.did.includes(kind)) return reply("すでに行っています。");
  // ログのメッセージの「対応」の行に足し、ボタンを付け直した内容
  const updated = (r) => {
    const embeds = i.message.embeds ?? [];
    const main = embeds[0];
    if (main) main.description = main.description.replace(/^\*\*対応:\*\* (.*)$/m, (_, cur) => `**対応:** ${cur === LOG_ONLY ? "" : `${cur} / `}${r}(${who})`);
    return { embeds, components: buttons(a.did), allowed_mentions: { parse: [] } };
  };
  const done = async (r) => {
    if (!r.startsWith("⚠️")) {
      a.did.push(kind);
      await saveActive(env, gid, a);
    }
    return updated(r);
  };
  // 認証パネルの一時停止は KV に書くだけなので、その場でメッセージを書き換えて応答する(Discord APIを使わない)
  if (kind === "verify") return json({ type: 7, data: await done(await apply(env, gid, kind, a.until, who)) });
  // 招待の一時停止は Discord APIを2回使うので、先に応答してから行う
  ctx.waitUntil(
    (async () => {
      const body = await done(await apply(env, gid, kind, a.until, who));
      await dc(env, `/channels/${i.message.channel_id}/messages/${i.message.id}`, { method: "PATCH", body: JSON.stringify(body) });
    })()
  );
  return json({ type: 6 });
}

// 投票(/poll)の部品: 選択肢・締め切りの読み取り、投票メッセージの表示、リアクションの付け外し
import { dc } from "../../lib/discord.js";
import { parseEmoji } from "../rr/emoji.js";

export const MAX_OPTIONS = 20; // Discord は1つのメッセージに付けられるリアクションが20種類まで
export const MAX_DAYS = 90; // 締め切りの最長
export const RESULTS = {
  live: "集計中も表示する(1分ごとに更新)",
  hidden: "締め切るまで隠す",
  reactions: "リアクションの数だけ(集計は締め切ったときに表示)",
};
// 絵文字を書かなかった選択肢に、順に割り当てる絵文字
const DEFAULT_EMOJIS = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣", "9️⃣", "🔟", ..."🇦🇧🇨🇩🇪🇫🇬🇭🇮🇯"];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const segmenter = new Intl.Segmenter("ja", { granularity: "grapheme" });

// 行の先頭の絵文字と、残りの文。絵文字がなければ { emoji: null, text }
function splitLine(line) {
  const custom = line.match(/^<a?:\w{2,32}:\d{15,25}>/);
  if (custom) return { emoji: parseEmoji(custom[0]), text: line.slice(custom[0].length).trim() };
  const first = segmenter.segment(line)[Symbol.iterator]().next().value?.segment ?? "";
  const e = first ? parseEmoji(first) : null;
  return e ? { emoji: e, text: line.slice(first.length).trim() } : { emoji: null, text: line };
}

// 選択肢の入力(1行に1つ。「🍎 りんご」「<:name:id> 文」「文だけ」)を読む。used: すでにある選択肢(追加のとき)
// { options: [{ k, l, a, t }] } か { error }
export function parseOptions(input, used = []) {
  const lines = String(input ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
  if (!lines.length) return { error: "選択肢を1行に1つ入力してください。" };
  if (used.length + lines.length > MAX_OPTIONS) return { error: `選択肢は合わせて${MAX_OPTIONS}個までです(いま${used.length}個、入力${lines.length}個)。` };
  const keys = new Set(used.map((o) => o.k));
  const parsed = lines.map(splitLine);
  // 絵文字を書いた選択肢を先に確保してから、書かなかったものに既定の絵文字を割り当てる
  for (const p of parsed) {
    if (!p.emoji) continue;
    if (keys.has(p.emoji.key)) return { error: `絵文字 ${p.emoji.label} が重複しています。選択肢ごとに違う絵文字にしてください。` };
    keys.add(p.emoji.key);
  }
  const free = DEFAULT_EMOJIS.map(parseEmoji).filter((e) => !keys.has(e.key));
  const options = [];
  for (const p of parsed) {
    const e = p.emoji ?? free.shift();
    if (!e) return { error: "自動で割り当てる絵文字が足りません。選択肢に絵文字を書いてください。" };
    if (p.text.length > 100) return { error: `選択肢は100文字までです:「${p.text.slice(0, 30)}…」` };
    if (!p.text && !p.emoji) return { error: "空の選択肢があります。" };
    options.push({ k: e.key, l: e.label, a: e.api, t: p.text });
  }
  return { options };
}

// 締め切りの入力を時刻(ms)にする。空なら null(締め切りなし)。読めなければ { error }
// 「30m」「3h」「2d」「1d12h」「30分」「3時間」「2日」(いまから)、「12/24 21:00」「2026/12/24 21:00」「2026-12-24 21:00」「12/24」(日本時間。時刻を省くと 23:59)
export function parseDeadline(input, now = Date.now()) {
  const s = String(input ?? "").normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
  if (!s) return { at: null };
  let at = null;
  const rel = s.replace(/日/g, "d").replace(/時間/g, "h").replace(/分/g, "m").replace(/\s/g, "");
  const m = rel.match(/^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?$/);
  if (m && (m[1] || m[2] || m[3])) at = now + ((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3] ?? 0)) * 60_000;
  else {
    const a = s.match(/^(?:(\d{4})[/-])?(\d{1,2})[/-](\d{1,2})(?: (\d{1,2}):(\d{2}))?$/);
    if (!a) return { error: "締め切りは「30m」「3h」「2d」か「12/24 21:00」(日本時間)のように入力してください。" };
    const jstNow = new Date(now + 9 * 3_600_000);
    let year = a[1] ? Number(a[1]) : jstNow.getUTCFullYear();
    const [mo, d, hh, mm] = [Number(a[2]), Number(a[3]), a[4] ? Number(a[4]) : 23, a[5] ? Number(a[5]) : 59];
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mm > 59) return { error: "締め切りの日時が正しくありません。" };
    at = Date.UTC(year, mo - 1, d, hh - 9, mm);
    if (!a[1] && at <= now) at = Date.UTC(++year, mo - 1, d, hh - 9, mm); // 年を省いて過ぎた日付なら来年
  }
  if (at <= now + 60_000) return { error: "締め切りは1分以上先にしてください。" };
  if (at > now + MAX_DAYS * 86_400_000) return { error: `締め切りは${MAX_DAYS}日以内にしてください。` };
  return { at };
}

const ts = (ms, f = "f") => `<t:${Math.floor(ms / 1000)}:${f}>`;
const bar = (n, total) => {
  const w = total ? Math.round((n / total) * 10) : 0;
  return "▰".repeat(w) + "▱".repeat(10 - w);
};

// 投票メッセージ(埋め込み + 管理ボタン)。t: 集計 { counts, voters }(集計を表示するときだけ)
export function pollMessage(p, t = null) {
  const closed = p.status === "closed";
  const show = closed || p.results === "live";
  const total = t ? Object.values(t.counts).reduce((a, b) => a + b, 0) : 0;
  const lines = p.options.map((o) => {
    const head = `${o.l} ${o.t ? `**${o.t}**` : ""}`.trim();
    if (!show || !t) return head;
    const n = t.counts[o.k] ?? 0;
    return `${head}\n${bar(n, total)} ${n}票(${total ? Math.round((n / total) * 100) : 0}%)`;
  });
  const info = [
    `**選べる数:** 最大 ${p.max_choices} 個${p.max_choices > 1 ? `(最後に付けた ${p.max_choices} 個が票になります)` : "(最後に付けたものが票になります)"}`,
    closed ? `**締め切り:** 締め切りました${p.closed_at ? `(${ts(p.closed_at)})` : ""}` : `**締め切り:** ${p.closes_at ? `${ts(p.closes_at)}(${ts(p.closes_at, "R")})` : "なし"}`,
    ...(p.voter_role ? [`**投票できる人:** <@&${p.voter_role}>`] : []),
    ...(show && t ? [`**投票した人:** ${t.voters}人`] : []),
    ...(!closed && p.results === "hidden" ? ["結果は締め切ったあとに表示します。"] : []),
    ...(!closed && p.results === "reactions" ? ["票数はリアクションの数です(botが付けた1つを除く)。集計は締め切ったあとに表示します。"] : []),
    `作成: <@${p.creator}>`,
  ];
  return {
    embeds: [
      {
        title: `📊 ${p.question}`.slice(0, 256),
        description: [p.description, lines.join("\n\n"), "", info.join("\n")].filter((x) => x !== null && x !== undefined && x !== false).join("\n\n").replace(/\n{3,}/g, "\n\n").slice(0, 4096),
        color: closed ? 0x80848e : 0x5865f2,
      },
    ],
    components: [{ type: 1, components: [{ type: 2, style: 2, custom_id: "poll_m:menu", label: "⚙️ 管理" }] }],
    allowed_mentions: { parse: [] },
  };
}

// 締め切りの結果の文(上位から)。結果の投稿に使う
export function resultLines(p, t) {
  const total = Object.values(t.counts).reduce((a, b) => a + b, 0);
  const sorted = [...p.options].sort((a, b) => (t.counts[b.k] ?? 0) - (t.counts[a.k] ?? 0));
  const top = t.counts[sorted[0]?.k] ?? 0;
  return sorted.map((o) => {
    const n = t.counts[o.k] ?? 0;
    return `${n === top && top > 0 ? "🏆 " : ""}${o.l} ${o.t} — **${n}票**(${total ? Math.round((n / total) * 100) : 0}%)`;
  });
}

// リアクションの付け外し。user なしで自分(bot)の分、"all" でその絵文字のリアクションを全部。レート制限(429)のときは待って数回やり直す
// 成功(または対象がもうない)なら true。guard を渡すと、毎回呼ぶ前に確かめ、false ならやめる(待っている間に状況が変わったとき)
export async function react(env, ch, mid, api, method, user = "@me", guard = null) {
  const path = `/channels/${ch}/messages/${mid}/reactions/${api}${user === "all" ? "" : `/${user}`}`;
  for (let n = 0; n < 4; n++) {
    if (guard && !(await guard())) return true;
    const r = await dc(env, path, { method });
    if (r.status !== 429) return r.ok || r.status === 404;
    const wait = (await r.json().catch(() => ({}))).retry_after ?? 1;
    await sleep(Math.min(Number(wait) || 1, 5) * 1000);
  }
  return false;
}

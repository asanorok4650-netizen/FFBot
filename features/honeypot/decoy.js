// ハニーポットの偽装: チャンネル名を毎日変え、ときどき bot が短い文を送ってすぐ消す(活動しているチャンネルに見せる)
// 単語はこのファイルの一覧から選ぶ(外部の API は使わない: 日本語の名前にするため・不適切な単語を避けるため・Worker の通信回数を使わないため)
// 時刻は「チャンネル × 日付(日本時間)」のハッシュで決める(何も保存しないので KV の書き込みがない。毎分の cron は KV の1キーを読むだけ)
//   名前の変更: 1日1回、6:00〜23:59 のどこか / 投稿: 1日 n 回、9:00〜23:59 のどこか
//   送った文は数秒後に同じ処理の中で消す。通知は出さない(SUPPRESS_NOTIFICATIONS)。bot の投稿なので、Gateway はハニーポットにも荒らし対策にも転送しない
// cron がその分に動かなかった・budget が足りなかったときは、その回は飛ばす(見た目だけの機能なので、やり直さない)
// FFBot 自身の操作なので、Anti-Nuke も数えない
// KV: honeypot:decoy = { [チャンネルID]: { g: サーバーID, r: 名前を変えるか(1/0), c: 1日の投稿回数(0 = 送らない) } }(config.js の saveHc が書く)
import { dc, send } from "../../lib/discord.js";
import { decoyIndex } from "./config.js";

// よくあるチャンネル名と、名前の前に付ける絵文字
const NAMES = [
  ["💬", "雑談"], ["💬", "雑談2"], ["💬", "自由雑談"], ["💬", "まったり雑談"], ["🌙", "深夜雑談"], ["☀️", "朝活"],
  ["🎮", "ゲーム募集"], ["🎮", "ゲーム雑談"], ["🎮", "ゲーム部"], ["📷", "画像置き場"], ["📷", "写真"], ["🎬", "動画共有"],
  ["🎵", "音楽"], ["🎵", "おすすめ曲"], ["📺", "アニメ"], ["📚", "漫画"], ["🎬", "映画"], ["⚽", "スポーツ"],
  ["🍳", "料理"], ["🐱", "ペット"], ["🎨", "イラスト"], ["✏️", "作業部屋"], ["📖", "勉強部屋"], ["❓", "質問"],
  ["💡", "おすすめ共有"], ["📝", "独り言"], ["📰", "ニュース"], ["🌸", "今日の出来事"], ["🍜", "グルメ"], ["✈️", "旅行"],
];
const SEP = ["", "｜", "・", "-"];

// 送る短い文(単語だけ、または話題 + 続き)
const WORDS = ["おはよう", "こんばんは", "おつかれ", "それな", "了解", "なるほど", "わかる", "草", "たしかに", "いいね", "ありがと", "あとで見る"];
const TOPICS = ["ゲーム", "新作", "配信", "アニメ", "映画", "週末", "夜ご飯", "明日"];
const TAILS = ["どうする?", "の話しよう", "楽しみ", "見た?", "なにする?", "どうだった?"];

// 文字列 → 32ビットの数(FNV-1a)。暗号ではなく、日ごとにばらけさせるだけ
export function hash(s) {
  let h = 0x811c9dc5;
  for (let n = 0; n < s.length; n++) {
    h ^= s.charCodeAt(n);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}
const pick = (list, h) => list[h % list.length];

// 日本時間の日付と、その日の何分目か
export function jst(t = Date.now()) {
  const d = new Date(t + 9 * 3_600_000);
  return { day: d.toISOString().slice(0, 10), min: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

// チャンネル名(seed で決まる)。例: 💬｜雑談 / 🎮ゲーム募集 / 雑談-2
export function decoyName(seed) {
  const [emoji, name] = pick(NAMES, seed);
  const style = (seed >>> 8) % 4;
  if (style === 0) return name;
  if (style === 1) return /\d$/.test(name) ? name : `${name}-${2 + ((seed >>> 12) % 2)}`; // 「雑談2-3」にしない
  return `${emoji}${pick(SEP, seed >>> 16)}${name}`;
}

// 送る文(seed で決まる)
export function decoyText(seed) {
  if (seed % 2 === 0) return pick(WORDS, seed >>> 4);
  return `${pick(TOPICS, seed >>> 4)}${pick(TAILS, seed >>> 12)}`;
}

// その日に名前を変える分(6:00〜23:59)と、投稿する分(9:00〜23:59。n 回)
export const renameMinute = (channelId, day) => 360 + (hash(`${channelId}:${day}:r`) % 1080);
export const chatMinutes = (channelId, day, n) => Array.from({ length: n }, (_, k) => 540 + (hash(`${channelId}:${day}:c${k}`) % 900));

const audit = (text) => ({ "X-Audit-Log-Reason": encodeURIComponent(text) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 名前を変える。Discord の応答を返す
export const rename = (env, channelId, name, reason) =>
  dc(env, `/channels/${channelId}`, { method: "PATCH", headers: audit(reason), body: JSON.stringify({ name }) });

// 毎分の cron(index.js の scheduled)。Discord API は、名前の変更1回・投稿1回につき2回(送信・削除)
export async function runDecoy(env, budget, now = Date.now()) {
  const entries = Object.entries(await decoyIndex(env));
  if (!entries.length) return;
  const { day, min } = jst(now);
  const sent = [];
  for (const [ch, e] of entries) {
    if (e.r && renameMinute(ch, day) === min && budget.left >= 1) {
      budget.left--;
      const r = await rename(env, ch, decoyName(hash(`${ch}:${day}:n`)), "ハニーポット: 偽装(チャンネル名の自動変更)").catch(() => null);
      if (!r?.ok) console.warn(`honeypot: チャンネル ${ch} の名前を変えられませんでした (${r?.status ?? "エラー"})`);
    }
    if (e.c && chatMinutes(ch, day, e.c).includes(min) && budget.left >= 2) {
      budget.left -= 2;
      const r = await send(env, ch, { content: decoyText(hash(`${ch}:${now}`)), flags: 4096, allowed_mentions: { parse: [] } }).catch(() => null);
      if (r?.ok) sent.push([ch, (await r.json()).id]);
      else {
        budget.left++; // 消す分は使わなかった
        console.warn(`honeypot: チャンネル ${ch} に偽装の投稿を送れませんでした (${r?.status ?? "エラー"})`);
      }
    }
  }
  if (!sent.length) return;
  // 少し待ってから消す(全チャンネル分をまとめて待つ)。失敗したら1回だけやり直す
  await sleep(3000 + Math.floor(Math.random() * 4000));
  for (const [ch, id] of sent) {
    const del = () => dc(env, `/channels/${ch}/messages/${id}`, { method: "DELETE" }).catch(() => null);
    let r = await del();
    if (!r?.ok && r?.status !== 404 && budget.left > 0) {
      budget.left--;
      await sleep(2000);
      r = await del();
    }
    if (!r?.ok && r?.status !== 404) console.error(`honeypot: 偽装の投稿 ${ch}/${id} を消せませんでした (${r?.status ?? "エラー"})`);
  }
}

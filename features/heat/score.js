// 荒らし対策(Heat)の判定。Gateway(Render)と Worker の両方から import する純粋な関数だけを置く(ほかのファイルを import しない)
// Gateway がメッセージを受けるたびに、ここで加点を求め、メモリの Heat に足す(保存しない)。Heat は時間で直線的に減る
// このファイルを変えたら Gateway の再デプロイが必要(.github/workflows/deploy-gateway.yml の PATHS に入っている)

// 加点の既定値(高度な設定で変えられる)
export const DEFAULT_POINTS = {
  post: 8, // 投稿ごとの基本点
  burst: 12, // 連投の追加点(直前の投稿から burstSec 秒以内)
  burstSec: 2,
  similar: 25, // 直近と同じ・似た内容
  mention: 6, // メンション1件(ユーザー・ロール)
  everyone: 30, // @everyone・@here(の試み)
  emoji: 2, // 絵文字1個(emojiFree 個を超えた分)
  emojiFree: 5,
  link: 6, // 添付ファイル・URL 1件
  invite: 40, // Discord の招待リンク(広告)
  danger: 60, // 危険なリンク(推測)
  blacklist: 100, // ブラックリストの語・URL
  long: 10, // 長文・改行の連打
};

// 強さのプリセット: 処罰ライン・レポートライン・減少の速さ(10秒あたり)を変える。加点はどれも同じ
export const PRESETS = {
  low: { label: "ゆるい", punish: 140, report: 90, decay: 30 },
  normal: { label: "ふつう", punish: 100, report: 60, decay: 25 },
  high: { label: "きびしい", punish: 75, report: 45, decay: 20 },
};
export const DEFAULT_TIMING = { cooldownMin: 5, reportMin: 5 }; // 処罰後に同じ人を見ない時間・レポートの間隔(分)

// プリセットと、高度な設定で変えた値(custom)を合成した最終値
export function resolve(preset, custom = {}) {
  const p = PRESETS[preset] ?? PRESETS.normal;
  const base = { ...DEFAULT_POINTS, punish: p.punish, report: p.report, decay: p.decay, ...DEFAULT_TIMING };
  const out = { ...base };
  for (const [k, v] of Object.entries(custom ?? {})) if (k in base && Number.isFinite(v)) out[k] = v;
  return out;
}
export const baseOf = (preset) => resolve(preset, {});

// 要素の名前(ログ・レポートに出す)
export const FACTOR_NAMES = {
  post: "投稿頻度",
  burst: "連投",
  similar: "同じ内容の繰り返し",
  mention: "メンション",
  everyone: "@everyone・@here",
  emoji: "絵文字",
  link: "添付・リンク",
  invite: "広告(招待リンク)",
  danger: "危険なリンク",
  blacklist: "ブラックリスト",
  long: "長文・改行",
};

// ---------- 判定の部品 ----------
export const normalize = (s) => String(s ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

const URL_RE = /https?:\/\/[^\s<>()]+/gi;
const INVITE_RE = /(?:discord(?:app)?\.com\/invite|discord\.(?:gg|io|me|li)|dsc\.gg)\/([a-z0-9-]{2,32})/gi;
const CUSTOM_EMOJI_RE = /<a?:\w{2,32}:\d{15,25}>/g;
const UNICODE_EMOJI_RE = /\p{Extended_Pictographic}/gu;
const SHORTENERS = new Set(["bit.ly", "tinyurl.com", "goo.gl", "is.gd", "cutt.ly", "rebrand.ly", "shorturl.at", "ow.ly", "buff.ly", "rb.gy", "t.ly", "tiny.cc", "v.gd", "shorte.st", "adf.ly", "grabify.link", "iplogger.org", "iplogger.com", "2no.co", "yip.su"]);
// 本物のドメイン(下の「似せたドメイン」の判定から外す)
const OFFICIAL = /(?:^|\.)(?:discord\.com|discord\.gg|discordapp\.com|discordapp\.net|discord\.media|discord\.dev|discord\.new|discordstatus\.com|steampowered\.com|steamcommunity\.com|steamstatic\.com|steamgames\.com)$/;
const LOOKALIKE = /d[i1l!|]+[s5$]+c[o0]+r[dcl]|st[e3]a+m|n[i1l]tr[o0]/;
const BAIT = /free\s*nitro|nitro\s*(?:free|gift)|steam\s*gift|airdrop|無料\s*nitro|nitro\s*無料/;

const hostOf = (url) => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
};

// 危険なリンク(推測)か。短縮URL・IPアドレスのURL・punycode・Discord/Steam/Nitro に似せたドメイン・「free nitro」などの文言とリンク
export function isDanger(text, urls) {
  for (const u of urls) {
    const h = hostOf(u);
    if (!h) continue;
    if (SHORTENERS.has(h)) return true;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h) || h.startsWith("[")) return true;
    if (h.split(".").some((part) => part.startsWith("xn--"))) return true;
    if (!OFFICIAL.test(h) && LOOKALIKE.test(h)) return true;
  }
  return urls.length > 0 && BAIT.test(text);
}

// 招待リンクのコード(小文字)
export function inviteCodes(text) {
  const out = [];
  for (const m of String(text ?? "").matchAll(INVITE_RE)) out.push(m[1].toLowerCase());
  return out;
}

// 3文字ずつの組の一致率(Jaccard)
function grams(s) {
  const g = new Set();
  for (let n = 0; n + 3 <= s.length; n++) g.add(s.slice(n, n + 3));
  return g;
}
export function similarity(a, b) {
  return similarityTo(a, null, b);
}
// xa: a の grams(a)(何度も比べるときに、1回だけ作って渡す。null なら作る)
function similarityTo(a, xa, b) {
  if (a === b) return 1;
  if (a.length < 8 || b.length < 8) return 0;
  const x = xa ?? grams(a);
  const y = grams(b);
  let both = 0;
  for (const t of x) if (y.has(t)) both++;
  return both / (x.size + y.size - both || 1);
}

export const SIMILAR_WINDOW_MS = 60_000; // この時間内の直近の投稿と比べる
export const RECENT_MAX = 5;
const TEXT_MAX = 300; // 比べるときに使う長さ(メモリを抑える)

// 1件のメッセージの加点 { 要素: 点 }。
// msg: { content, mentions(人数), roleMentions(数), everyone(bool), attachments(数), stickers(数) }
// prev: { last(直前の投稿の時刻), recent: [{ t: 正規化した本文, at }] }、opt: { blacklist: [小文字の語], ownInvites: Set(許可する招待コード) }
// 戻り値: { add, text(正規化した本文。次の比較に使う) }
export function scoreMessage(msg, prev, P, now, opt = {}) {
  const add = {};
  const put = (k, v) => {
    if (v > 0) add[k] = (add[k] ?? 0) + v;
  };
  const raw = String(msg.content ?? "");
  const low = normalize(raw); // 正規化は1回だけ(毎メッセージなので)
  const text = low.slice(0, TEXT_MAX);
  put("post", P.post);
  if (prev?.last && now - prev.last < P.burstSec * 1000) put("burst", P.burst);
  if (text) {
    let xa = null; // 自分の本文の3文字ずつの組(比べる相手があるときだけ、1回作る)
    const near = (r) => {
      if (r.t !== text && text.length >= 8 && r.t.length >= 8) xa ??= grams(text);
      return similarityTo(text, xa, r.t) >= 0.8;
    };
    if ((prev?.recent ?? []).some((r) => now - r.at < SIMILAR_WINDOW_MS && near(r))) put("similar", P.similar);
  }
  put("mention", ((msg.mentions ?? 0) + (msg.roleMentions ?? 0)) * P.mention);
  if (msg.everyone || /@(?:everyone|here)\b/.test(raw)) put("everyone", P.everyone);
  const emojis = (raw.match(CUSTOM_EMOJI_RE)?.length ?? 0) + (raw.replace(CUSTOM_EMOJI_RE, "").match(UNICODE_EMOJI_RE)?.length ?? 0);
  put("emoji", Math.max(0, emojis - P.emojiFree) * P.emoji);
  const urls = raw.match(URL_RE) ?? [];
  put("link", ((msg.attachments ?? 0) + (msg.stickers ?? 0) + urls.length) * P.link);
  const codes = inviteCodes(raw).filter((c) => !opt.ownInvites?.has(c));
  if (codes.length) put("invite", P.invite);
  if (isDanger(text, urls)) put("danger", P.danger);
  if ((opt.blacklist ?? []).some((w) => w && low.includes(w))) put("blacklist", P.blacklist);
  if (raw.length > 1000 || (raw.match(/\n/g)?.length ?? 0) > 20) put("long", P.long);
  return { add, text };
}

// 時間で減らす。state: { heat, parts: { 要素: 点 }, at }。要素ごとの点も同じ割合で減らす(戻り値は新しい state。元は変えない)
export function decayed(state, decayPer10s, now) {
  if (!state || !state.heat) return { heat: 0, parts: {}, at: now };
  const heat = Math.max(0, state.heat - (decayPer10s * Math.max(0, now - state.at)) / 10_000);
  const r = state.heat ? heat / state.heat : 0;
  const parts = {};
  if (heat > 0) for (const [k, v] of Object.entries(state.parts ?? {})) if (v * r >= 0.5) parts[k] = v * r;
  return { heat, parts, at: now };
}

// 主な要素(多い順) [[要素, 点], ...]
export const topParts = (parts, n = 3) =>
  Object.entries(parts ?? {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, n);
export const partsText = (parts, n = 3) => topParts(parts, n).map(([k, v]) => `${FACTOR_NAMES[k] ?? k} ${Math.round(v)}`).join("・") || "—";

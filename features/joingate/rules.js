// Join Gate(参加者の条件の確認)と Anti-Join Raid(参加の Heat)の判定。Gateway(Render)と Worker の両方から import する純粋な関数だけを置く(ほかのファイルを import しない)
// Gateway が参加(GUILD_MEMBER_ADD)を受けるたびに、ここで条件の確認と参加の Heat の加点を行う(メモリだけ。保存しない)
// このファイルを変えたら Gateway の再デプロイが必要(.github/workflows/deploy-gateway.yml の PATHS に入っている)

// ---------- Join Gate ----------
// 確認できる条件。bot は「自己紹介」を読めないので、名前(ユーザー名・表示名)だけを見る
export const CHECKS = {
  age: { label: "アカウントの作成から日が浅い", short: "新しいアカウント" },
  avatar: { label: "プロフィール画像がない", short: "画像なし" },
  invite: { label: "名前に招待リンク・URL", short: "名前に招待・URL" },
  words: { label: "名前に禁止の語", short: "名前に禁止の語" },
  random: { label: "ランダムな文字列のような名前(推測)", short: "ランダムな名前" },
  rejoin: { label: "抜けてから入り直した", short: "入り直し" },
};
export const DEFAULT_CHECKS = ["age", "avatar", "invite", "words"];
export const DEFAULT_AGE_DAYS = 7;

export const normalize = (s) => String(s ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

// Discord の ID(snowflake)から、アカウントの作成時刻(ms)
export const createdAt = (id) => {
  try {
    return Number((BigInt(id) >> 22n) + 1420070400000n);
  } catch {
    return 0;
  }
};
export const ageDays = (id, now = Date.now()) => Math.max(0, Math.floor((now - createdAt(id)) / 86_400_000));

const INVITE_RE = /discord(?:app)?\.com\/invite|discord\.(?:gg|io|me|li)\/|dsc\.gg\/|\.gg\/[a-z0-9-]{2,}|https?:\/\/|www\./i;
const CONSONANTS = /[bcdfghjklmnpqrstvwxz]{6,}/;

// ランダムな文字列のような名前か(推測)。「ab1234」「name123456」のような長い数字、母音のない長い並び(「taro2003」のような名前+年は当てはまらない)
export function looksRandom(name) {
  const s = normalize(name).replace(/[._]/g, "");
  if (s.length < 6) return false;
  if (/^[a-z]{1,3}\d{4,}$/.test(s) || /\d{6,}$/.test(s)) return true;
  return CONSONANTS.test(s);
}

// g: Gateway に渡す Join Gate の設定 { c: 確認する条件, a: 何日未満を新しいとするか, w: 禁止の語(normalize 済み) }
// user: 生の user(id, username, global_name, avatar) / flags: メンバーの flags(1 = 入り直し)
// 戻り値: 当てはまった条件のキーの配列
export function gateFailures(user, flags, g, now = Date.now()) {
  const c = g?.c ?? [];
  const out = [];
  const names = [user?.username, user?.global_name].filter(Boolean).map(normalize);
  if (c.includes("age") && ageDays(user.id, now) < (g.a ?? DEFAULT_AGE_DAYS)) out.push("age");
  if (c.includes("avatar") && !user?.avatar) out.push("avatar");
  if (c.includes("invite") && names.some((n) => INVITE_RE.test(n))) out.push("invite");
  if (c.includes("words") && (g.w ?? []).length && names.some((n) => g.w.some((w) => w && n.includes(w)))) out.push("words");
  if (c.includes("random") && user?.username && looksRandom(user.username)) out.push("random");
  if (c.includes("rejoin") && ((flags ?? 0) & 1) === 1) out.push("rejoin");
  return out;
}

// ---------- Anti-Join Raid(参加の Heat) ----------
// サーバーごとに1つの Heat を持ち、参加ごとに加点、時間で直線的に減る。ラインを超えたらレイドとして Worker に送る
export const RAID_POINTS = {
  join: 10, // 参加1人ごとの基本点
  gate: 10, // Join Gate の条件に当てはまった(Join Gate がオンのときだけ)
  young: 5, // 作成から7日未満のアカウント(Join Gate の設定とは別。常に見る)
  similar: 10, // 直近(1分)に参加した人と似た名前(数字を除いて同じ)
  close: 8, // 直近に参加した人と、アカウントの作成時刻が1時間以内(まとめて作られたアカウント)
  spike: 10, // 直近1分の参加の数が、このサーバーのふだんより飛び抜けて多い(3σ法。下の spikeOf)
};
// sigma: 「ふだんより多い」とみなす、平均からの標準偏差の倍数(ふつうは3σ)
export const RAID_PRESETS = {
  low: { label: "ゆるい", line: 150, decay: 15, sigma: 4 },
  normal: { label: "ふつう", line: 100, decay: 10, sigma: 3 },
  high: { label: "きびしい", line: 70, decay: 7, sigma: 2.5 },
};
export const raidValues = (preset) => ({ ...RAID_POINTS, ...(RAID_PRESETS[preset] ?? RAID_PRESETS.normal) });
export const RAID_FACTORS = { join: "参加", gate: "Join Gate の条件", young: "新しいアカウント", similar: "似た名前", close: "作成時刻が近い", spike: "ふだんより多い参加" };
export const RECENT_MS = 60_000; // 似た名前・作成時刻を比べる範囲
export const RECENT_MAX = 50;
export const MIN_JOINS = 5; // 直近1分にこの人数以上が参加していないと、ラインを超えてもレイドとみなさない(数人の新しいアカウントだけで検知しないように)
export const YOUNG_DAYS = 7;

// 名前の骨格(数字・記号を除いて小文字)。3文字未満なら比べない
export const skeleton = (name) => {
  const s = normalize(name).replace(/[^\p{L}]/gu, "");
  return s.length >= 3 ? s : "";
};

// 参加1人ぶんの加点。j: { id, sk: 骨格, created, gate: 条件に当てはまったか }、recent: 直近の参加 [{ sk, created, at }]、v: raidValues
export function raidPoints(j, recent, v, now = Date.now()) {
  const add = { join: v.join };
  if (j.gate) add.gate = v.gate;
  if (now - j.created < YOUNG_DAYS * 86_400_000) add.young = v.young;
  const near = recent.filter((r) => now - r.at < RECENT_MS);
  if (j.sk && near.some((r) => r.sk === j.sk)) add.similar = v.similar;
  if (near.some((r) => Math.abs(r.created - j.created) < 3_600_000)) add.close = v.close;
  // ふだんより多い参加: しきい値をどれだけ超えたか(z − sigma。最大3)に応じて加点する。少し超えただけ(ふだんの揺れでも1日に何度か起きる)ではほとんど加点しない
  if (j.spike > 0) add.spike = Math.round(v.spike * Math.min(3, j.spike));
  return add;
}

// ---------- ふだんの参加との比較(3σ法) ----------
// サーバーごとに、1分ごとの参加の数を直近 BASE_MIN 分ぶん持ち(Gateway のメモリ。人数だけで、誰かは持たない)、その平均と標準偏差を「ふだん」とする
// 直近60秒の参加の数が 平均 + sigma × 標準偏差 以上なら「ふだんより多い」。標準偏差の下限は 1 と √平均
// 直近60秒は参加のたびに見るので、3σ を少し超えるだけの揺れは、ふだんでも1日に何度か起きる。そのため加点は超えた分に比例させ、これだけではラインに届きにくくする
// 記録が揃ったら、ふだんの参加の分を Heat の減る速さに足す(ofBase)。ふだんより多い間は、参加ごとに飛び抜け具合に応じて加点する(raidPoints の spike)
// 見始めて BASE_PARTIAL_MIN 分までは、レイドとみなさない(差し引けるようになったら Heat を0から数え直す。gateway/joins.js)
// 見始めてから BASE_READY_MIN 分たつまでは「ふだんより多い」の判定をしない。ふだんの分を差し引くのは BASE_PARTIAL_MIN 分から(Gateway の再起動で、ふだんの記録も消えるので、参加の多いサーバーが再起動のたびに誤検知しないように早めに始める)
// ふだんより多い間の参加は記録しない(レイドで「ふだん」が引き上げられ、続けて来たレイドを見逃さないように)
export const BASE_MIN = 360;
export const BASE_READY_MIN = 30;
export const BASE_PARTIAL_MIN = 2;

// counts: Map<分(epoch 分), 人数>、since: 見始めた分、nowMin: いまの分。{ ready: 判定できる, partial: 平均だけ使える, mean, sd, minutes }
export function baseline(counts, since, nowMin) {
  const minutes = Math.min(BASE_MIN, nowMin - since);
  if (minutes < BASE_PARTIAL_MIN) return { ready: false, partial: false, mean: 0, sd: 0, minutes: Math.max(0, minutes) };
  let sum = 0;
  let sq = 0;
  for (const [m, n] of counts) {
    if (m < nowMin - minutes || m >= nowMin) continue;
    sum += n;
    sq += n * n;
  }
  const mean = sum / minutes;
  const sd = Math.sqrt(Math.max(0, sq / minutes - mean * mean));
  return { ready: minutes >= BASE_READY_MIN, partial: true, mean, sd, minutes };
}

// ふだんの参加の分の、Heat の減る速さ(10秒あたり)への上乗せ。1分あたり (平均 + 標準偏差) 人 × 基本点 を10秒あたりにする
// ふつうのアカウントが、ふだんどおりのペースで参加するだけなら Heat がたまらないようにする(参加の多いサーバーの誤検知を防ぐ)
// 平均だけを差し引くと、ふだんのばらつきで Heat が上下しながら少しずつ高くなっていくことがあるので、標準偏差の分も差し引く
export const ofBase = (base, v) => ((base.mean + base.sd) * v.join) / 6;

// レイドとみなす最低の人数(直近1分)。ふだんの参加が多いサーバーでは、ふだんの平均 + 3 も満たす必要がある
export const minJoins = (base) => Math.max(MIN_JOINS, base?.partial ? Math.ceil(base.mean + 3) : 0);

// 直近60秒の参加の数 cur が、ふだんより飛び抜けて多いか。{ spike, z }
export function spikeOf(cur, base, sigma) {
  if (!base.ready) return { spike: false, z: 0 };
  // 参加の数のばらつきは、ふつうポアソン分布(標準偏差 = √平均)くらいなので、それより小さく見積もらない
  const z = (cur - base.mean) / Math.max(1, base.sd, Math.sqrt(base.mean));
  return { spike: cur >= MIN_JOINS && z >= sigma, z };
}

// 減らした Heat(10秒あたり decay)
export const decayedHeat = (heat, at, decay, now) => Math.max(0, heat - (decay * (now - at)) / 10_000);

// 内訳の文(ログ用)。parts: { 要素: 点 }
export const raidPartsText = (parts) =>
  Object.entries(parts ?? {})
    .filter(([k, v]) => RAID_FACTORS[k] && v > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${RAID_FACTORS[k]} ${Math.round(v)}`)
    .join(" / ") || "なし";

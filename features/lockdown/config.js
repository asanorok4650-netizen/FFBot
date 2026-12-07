// ロックダウンの設定(KV: lockdown:cfg:<guild>)と、拒否する権限
export const BITS = {
  SEND: 1n << 11n, // メッセージを送信(ボイス・ステージのチャットも)
  SEND_IN_THREADS: 1n << 38n, // スレッドでメッセージを送信
  CREATE_PUBLIC_THREADS: 1n << 35n,
  CREATE_PRIVATE_THREADS: 1n << 36n,
  ADD_REACTIONS: 1n << 6n,
  CONNECT: 1n << 20n, // ボイスに接続
};

// 追加で止められるもの(送信は常に止める)
export const EXTRAS = {
  threads: { label: "スレッドの作成", description: "公開・非公開スレッドを作れなくする", bits: BITS.CREATE_PUBLIC_THREADS | BITS.CREATE_PRIVATE_THREADS },
  reactions: { label: "リアクション", description: "リアクションを付けられなくする", bits: BITS.ADD_REACTIONS },
  voice: { label: "ボイスの接続", description: "ボイス・ステージに接続できなくする", bits: BITS.CONNECT },
};

export const DEFAULTS = {
  extras: ["threads"],
  categories: [], // 空ならすべてのチャンネル。指定するとそのカテゴリ内のチャンネルだけ
  exempt: [], // 除外するチャンネル(カテゴリを選ぶと中のチャンネルもすべて除外)
  announce: true, // 各チャンネルにお知らせを投稿する
  lockMessage: "🚨 現在このサーバーはロックダウン中です。解除までしばらくお待ちください。",
  unlockMessage: "🔓 ロックダウンを解除しました。ご協力ありがとうございました。",
};

// メッセージを送れるチャンネル(テキスト・お知らせ・ボイス・ステージ)と、対象にするチャンネル(+フォーラム・メディア)
export const POSTABLE = new Set([0, 5, 2, 13]);
export const TARGET_TYPES = new Set([0, 5, 2, 13, 15, 16]);

const key = (gid) => `lockdown:cfg:${gid}`;

export async function loadLc(env, gid) {
  let s = {};
  try {
    s = JSON.parse((await env.KV.get(key(gid))) || "{}");
  } catch {}
  return { ...DEFAULTS, ...s };
}
export const saveLc = (env, gid, cfg) => env.KV.put(key(gid), JSON.stringify(cfg));

// 拒否する権限(送信 + 選んだもの)
export const bitsOf = (cfg) => cfg.extras.reduce((b, k) => b | (EXTRAS[k]?.bits ?? 0n), BITS.SEND | BITS.SEND_IN_THREADS);

// 権限ビットを読める形にする
export function describeBits(bits) {
  const names = ["送信"];
  for (const e of Object.values(EXTRAS)) if ((bits & e.bits) === e.bits) names.push(e.label);
  return names.join("・");
}

// サーバーのチャンネル一覧から、ロックダウンの対象を選ぶ
export function targetsOf(cfg, channels) {
  const exempt = new Set(cfg.exempt);
  const cats = new Set(cfg.categories);
  return channels.filter(
    (c) =>
      TARGET_TYPES.has(c.type) &&
      !exempt.has(c.id) &&
      !(c.parent_id && exempt.has(c.parent_id)) &&
      (!cats.size || (c.parent_id && cats.has(c.parent_id)))
  );
}

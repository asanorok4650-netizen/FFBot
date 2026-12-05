// /permsim の計算部分: Discordの権限計算(サーバー全体のロール権限 → チャンネルの上書き)を再現する
// 参考: https://discord.com/developers/docs/topics/permissions#permission-overwrites
const b = (n) => 1n << BigInt(n);

export const P = {
  MANAGE_CHANNELS: b(4),
  ADMIN: b(3),
  ADD_REACTIONS: b(6),
  STREAM: b(9),
  VIEW: b(10),
  SEND: b(11),
  SEND_TTS: b(12),
  MANAGE_MESSAGES: b(13),
  EMBED_LINKS: b(14),
  ATTACH: b(15),
  HISTORY: b(16),
  MENTION_EVERYONE: b(17),
  EXTERNAL_EMOJIS: b(18),
  CONNECT: b(20),
  SPEAK: b(21),
  MUTE_MEMBERS: b(22),
  MOVE_MEMBERS: b(24),
  USE_VAD: b(25),
  MANAGE_ROLES: b(28),
  MANAGE_THREADS: b(34),
  CREATE_PUBLIC: b(35),
  CREATE_PRIVATE: b(36),
  SEND_IN_THREADS: b(38),
};
export const ALL = (1n << 53n) - 1n;

// 一覧・詳細の対象にするチャンネルの種類(0=テキスト, 2=ボイス, 4=カテゴリ, 5=アナウンス, 13=ステージ, 15=フォーラム, 16=メディア)
export const CH_TYPES = [0, 2, 4, 5, 13, 15, 16];
export const isVoice = (t) => t === 2 || t === 13;
const isForum = (t) => t === 15 || t === 16;

const has = (p, bit) => (p & bit) === bit;

// サーバー全体での権限(@everyone + 持っているロール)。オーナー・管理者なら全部
export function basePerms(roles, gid, roleIds, isOwner = false) {
  if (isOwner) return ALL;
  const byId = new Map(roles.map((r) => [r.id, r]));
  let p = BigInt(byId.get(gid)?.permissions ?? 0);
  for (const id of roleIds) p |= BigInt(byId.get(id)?.permissions ?? 0);
  return has(p, P.ADMIN) ? ALL : p;
}

// 対象(ロールID一覧 + メンバーID)に効く上書きを、適用される順(@everyone → ロール → メンバー)に返す
export function applicableOverwrites(ch, gid, roleIds, memberId) {
  const ows = ch.permission_overwrites ?? [];
  return [
    ...ows.filter((o) => o.id === gid),
    ...ows.filter((o) => o.type === 0 && o.id !== gid && roleIds.includes(o.id)),
    ...ows.filter((o) => o.type === 1 && memberId && o.id === memberId),
  ];
}

// チャンネルでの最終的な権限
export function channelPerms(base, ch, gid, roleIds, memberId) {
  if (base === ALL) return ALL;
  const ows = ch.permission_overwrites ?? [];
  let p = base;
  // 1. @everyone の上書き
  const ev = ows.find((o) => o.id === gid);
  if (ev) p = (p & ~BigInt(ev.deny)) | BigInt(ev.allow);
  // 2. ロールの上書き(全ロールの拒否をまとめて適用 → 全ロールの許可をまとめて適用。許可が優先)
  let allow = 0n;
  let deny = 0n;
  for (const o of ows) {
    if (o.type === 0 && o.id !== gid && roleIds.includes(o.id)) {
      allow |= BigInt(o.allow);
      deny |= BigInt(o.deny);
    }
  }
  p = (p & ~deny) | allow;
  // 3. メンバー個別の上書き
  const mo = memberId && ows.find((o) => o.type === 1 && o.id === memberId);
  if (mo) p = (p & ~BigInt(mo.deny)) | BigInt(mo.allow);

  // 暗黙のルール: 見られなければ何もできない / 送信できなければ添付・メンションなどもできない / 接続できなければ発言などもできない
  if (!has(p, P.VIEW)) return 0n;
  if (!has(p, P.SEND)) p &= ~(P.MENTION_EVERYONE | P.SEND_TTS | P.ATTACH | P.EMBED_LINKS);
  if (isVoice(ch.type) && !has(p, P.CONNECT)) p &= ~(P.SPEAK | P.STREAM | P.USE_VAD | P.MUTE_MEMBERS | P.MOVE_MEMBERS);
  return p;
}

// ---------- 一覧用の要約 ----------
// 🟢 見る＋送信(ボイスは接続＋発言) / 🟡 見るだけ / 🔴 見えない
export function statusOf(p, type) {
  if (!has(p, P.VIEW)) return "red";
  if (isVoice(type)) return has(p, P.CONNECT) && has(p, P.SPEAK) ? "green" : "yellow";
  return has(p, P.SEND) ? "green" : "yellow";
}
export const DOT = { green: "🟢", yellow: "🟡", red: "🔴" };

// 送信など基本以外にできる操作のアイコン
const EXTRA_TEXT = [
  [P.CREATE_PUBLIC, "🧵"],
  [P.ATTACH, "📎"],
  [P.MENTION_EVERYONE, "📢"],
  [P.MANAGE_MESSAGES, "🛠️"],
];
const EXTRA_VOICE = [
  [P.STREAM, "📹"],
  [P.MUTE_MEMBERS, "🛠️"],
];
export const extrasOf = (p, type) =>
  (isVoice(type) ? EXTRA_VOICE : EXTRA_TEXT)
    .filter(([bit]) => has(p, bit))
    .map(([, e]) => e)
    .join("");

export const LEGEND = [
  "🟢 見る＋送信(ボイスは接続＋発言)　🟡 見るだけ　🔴 見えない",
  "🧵 スレッド作成　📎 ファイル添付　📢 @everyone　📹 配信・カメラ　🛠️ モデレーション",
].join("\n");

// ---------- 詳細用の権限一覧 ----------
const TEXT_ITEMS = (type) => [
  [P.VIEW, "チャンネルを見る"],
  [P.HISTORY, "メッセージ履歴を読む"],
  [P.SEND, isForum(type) ? "投稿を作成" : "メッセージを送信"],
  [P.SEND_IN_THREADS, "スレッド・投稿内で送信"],
  ...(isForum(type) ? [] : [[P.CREATE_PUBLIC, "公開スレッドを作成"], [P.CREATE_PRIVATE, "プライベートスレッドを作成"]]),
  [P.ATTACH, "ファイルを添付"],
  [P.EMBED_LINKS, "埋め込みリンク"],
  [P.ADD_REACTIONS, "リアクションを追加"],
  [P.EXTERNAL_EMOJIS, "外部の絵文字を使う"],
  [P.MENTION_EVERYONE, "@everyone・@here にメンション"],
];
const VOICE_ITEMS = [
  [P.VIEW, "チャンネルを見る"],
  [P.CONNECT, "接続"],
  [P.SPEAK, "発言"],
  [P.STREAM, "配信・カメラ"],
  [P.USE_VAD, "音声検出を使う"],
  [P.SEND, "チャットに送信"],
];
const MOD_ITEMS = (type) => [
  [P.MANAGE_MESSAGES, "メッセージの管理"],
  ...(isVoice(type) ? [] : [[P.MANAGE_THREADS, "スレッドの管理"]]),
  ...(isVoice(type) || type === 4 ? [[P.MUTE_MEMBERS, "メンバーをミュート"], [P.MOVE_MEMBERS, "メンバーを移動"]] : []),
  [P.MANAGE_CHANNELS, "チャンネルの管理"],
  [P.MANAGE_ROLES, "権限の編集"],
];

// 詳細に出すグループ [{ name, items: [[bit, label], ...] }]
export function itemGroups(type) {
  const groups = [];
  if (type === 4) {
    groups.push({ name: "💬 テキスト", items: TEXT_ITEMS(0) }, { name: "🔊 ボイス", items: VOICE_ITEMS.slice(1, 4) });
  } else if (isVoice(type)) {
    groups.push({ name: "🔊 ボイス", items: VOICE_ITEMS });
  } else {
    groups.push({ name: "💬 テキスト", items: TEXT_ITEMS(type) });
  }
  groups.push({ name: "🛠️ 管理", items: MOD_ITEMS(type) });
  return groups;
}

// 上書きの説明に使う短い名前(詳細に出す権限だけ)
export const SHORT = [
  [P.VIEW, "見る"],
  [P.HISTORY, "履歴"],
  [P.SEND, "送信"],
  [P.SEND_IN_THREADS, "スレッド内送信"],
  [P.CREATE_PUBLIC, "公開スレッド"],
  [P.CREATE_PRIVATE, "非公開スレッド"],
  [P.ATTACH, "添付"],
  [P.EMBED_LINKS, "埋め込み"],
  [P.ADD_REACTIONS, "リアクション"],
  [P.EXTERNAL_EMOJIS, "外部絵文字"],
  [P.MENTION_EVERYONE, "@everyone"],
  [P.CONNECT, "接続"],
  [P.SPEAK, "発言"],
  [P.STREAM, "配信"],
  [P.USE_VAD, "音声検出"],
  [P.MANAGE_MESSAGES, "メッセージ管理"],
  [P.MANAGE_THREADS, "スレッド管理"],
  [P.MUTE_MEMBERS, "ミュート"],
  [P.MOVE_MEMBERS, "移動"],
  [P.MANAGE_CHANNELS, "チャンネル管理"],
  [P.MANAGE_ROLES, "権限の編集"],
];
export { has };

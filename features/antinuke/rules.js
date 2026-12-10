// Anti-Nuke の判定ルール。Gateway(Render)と Worker の両方から import する純粋な関数だけを置く(ほかのファイルを import しない)
// Gateway は監査ログのイベント(GUILD_AUDIT_LOG_ENTRY_CREATE)を受けるたびに、ここで「どの種類の操作か」を決め、人ごとに数える
// このファイルを変えたら Gateway の再デプロイが必要(.github/workflows/deploy-gateway.yml の PATHS に入っている)

// 監査ログの種類(action_type)
export const A = {
  GUILD_UPDATE: 1,
  CHANNEL_CREATE: 10,
  CHANNEL_UPDATE: 11,
  CHANNEL_DELETE: 12,
  OVERWRITE_CREATE: 13,
  OVERWRITE_UPDATE: 14,
  OVERWRITE_DELETE: 15,
  MEMBER_KICK: 20,
  MEMBER_PRUNE: 21,
  MEMBER_BAN_ADD: 22,
  MEMBER_BAN_REMOVE: 23,
  MEMBER_UPDATE: 24,
  MEMBER_ROLE_UPDATE: 25,
  BOT_ADD: 28,
  ROLE_CREATE: 30,
  ROLE_UPDATE: 31,
  ROLE_DELETE: 32,
  WEBHOOK_CREATE: 50,
  WEBHOOK_UPDATE: 51,
  WEBHOOK_DELETE: 52,
};

// 監視する操作の種類と、既定のしきい値(同じ人が window 秒以内にこの件数)。count 0 は監視しない
// byChannel: 件数ではなく、変えられたチャンネルの数で数える(1つのチャンネルで複数のロールの上書きを変えても1つ)
export const KINDS = {
  chDel: { label: "チャンネルの削除", count: 3 },
  chNew: { label: "チャンネルの作成", count: 6 },
  roleDel: { label: "ロールの削除", count: 3 },
  roleNew: { label: "ロールの作成", count: 6 },
  ban: { label: "BAN", count: 3 },
  kick: { label: "キック・一括削除", count: 4 },
  webhook: { label: "Webhook の作成・削除", count: 3 },
  danger: { label: "危険な権限の付与", count: 1 },
  botAdd: { label: "bot の追加", count: 1 },
  guild: { label: "サーバー設定の変更", count: 1 },
  ow: { label: "チャンネルの権限の変更", count: 10, byChannel: true },
};
// 数の単位(表示用)
export const unitOf = (kind) => (KINDS[kind]?.byChannel ? "チャンネル" : "件");
// 数える単位がチャンネルの種類
export const BY_CHANNEL = new Set(Object.keys(KINDS).filter((k) => KINDS[k].byChannel));
// 操作の一覧 [{ kinds, target }] で、その種類が何件(byChannel ならいくつのチャンネル)か
export function countOf(acts, kind) {
  const hit = acts.filter((x) => x.kinds?.includes(kind));
  return BY_CHANNEL.has(kind) ? new Set(hit.map((x) => x.target)).size : hit.length;
}
export const DEFAULT_WINDOW = 60; // 秒
// 1件の事件で保存する操作の上限(D1 の書き込みを抑える)。Gateway もこれを超えたら NUKE_MORE を送らない
export const MAX_ACTIONS = 300;
// 隔離を勝手に解く操作(件数に関係なく、すぐ事件にする。設定でオフにできない)
export const UNQ = "unq";
export const LABELS = { ...Object.fromEntries(Object.entries(KINDS).map(([k, d]) => [k, d.label])), [UNQ]: "隔離の解除" };
// 既定で隔離する種類(ほかはログだけ)
export const DEFAULT_QKINDS = ["chDel", "chNew", "roleDel", "roleNew", "ban", "kick", "webhook"];

// 危険な権限: 管理者・メンバーのキック・BAN・チャンネルの管理・サーバーの管理・@everyone へのメンション・ロールの管理・Webhook の管理
const b = (n) => 1n << BigInt(n);
export const DANGER_BITS = b(3) | b(1) | b(2) | b(4) | b(5) | b(17) | b(28) | b(29);
const big = (v) => {
  try {
    return BigInt(v ?? 0);
  } catch {
    return 0n;
  }
};
const changeOf = (e, key) => (e.changes ?? []).find((c) => c.key === key);
// 権限が新しく危険なビットを得たか
const gained = (oldV, newV) => (big(newV) & DANGER_BITS & ~big(oldV)) !== 0n;

// 監査ログの1件 → 当てはまる種類 [{ kind, instant }](instant: 件数に関係なく、すぐ事件にする)
// rolePerms(roleId) → 権限(文字列)か null: 人にロールを付けたとき、そのロールが危険かを調べるのに使う(Gateway のキャッシュ)
// q: { users: 隔離中の人, role: 隔離ロール, botRole: FFBot のロール } … 隔離を解く操作を見つけるのに使う
export function kindsOf(e, rolePerms = () => null, q = {}) {
  const t = Number(e?.action_type);
  const out = [];
  const add = (kind, instant = false) => out.push({ kind, instant });
  if (isUnquarantine(e, q)) add(UNQ, true);
  switch (t) {
    case A.CHANNEL_DELETE:
      add("chDel");
      break;
    case A.CHANNEL_CREATE:
      add("chNew");
      break;
    case A.ROLE_DELETE:
      add("roleDel");
      break;
    case A.ROLE_CREATE: {
      add("roleNew");
      const p = changeOf(e, "permissions");
      if (p && gained(0, p.new_value)) add("danger");
      break;
    }
    case A.ROLE_UPDATE: {
      const p = changeOf(e, "permissions");
      if (p && gained(p.old_value, p.new_value)) add("danger");
      break;
    }
    case A.MEMBER_ROLE_UPDATE: {
      const added = changeOf(e, "$add")?.new_value ?? [];
      if (added.some((r) => gained(0, rolePerms(r.id)))) add("danger");
      break;
    }
    case A.MEMBER_BAN_ADD:
      add("ban");
      break;
    case A.MEMBER_KICK:
      add("kick");
      break;
    case A.MEMBER_PRUNE:
      add("kick", true); // 一括削除は1回で多くの人を外すので、すぐ事件にする
      break;
    case A.WEBHOOK_CREATE:
    case A.WEBHOOK_DELETE:
      add("webhook");
      break;
    case A.BOT_ADD:
      add("botAdd");
      break;
    case A.GUILD_UPDATE:
      add("guild");
      break;
    case A.OVERWRITE_CREATE:
    case A.OVERWRITE_UPDATE:
    case A.OVERWRITE_DELETE:
      add("ow"); // 対象(target_id)はチャンネル。チャンネルの数で数える
      break;
  }
  return out;
}

// FFBot が人の代わりに行った権限の上書きの変更(/channelrole・/permsim のパネル)なら、その人のID。ほかは null
// 監査ログの理由の末尾が「(<ユーザー名>, <ユーザーID>)」(features/channelrole/core.js applyMode)。
// FFBot が操作した件の理由は FFBot しか付けられないので、ほかの人が別人のせいにすることはできない(呼び出し側で、操作した人が FFBot のときだけ使う)
const BEHALF_RE = /^\/(?:channelrole|permsim) \S+ \(.*, (\d{15,25})\)$/s;
export function onBehalfOf(e) {
  const t = Number(e?.action_type);
  if (t !== A.OVERWRITE_CREATE && t !== A.OVERWRITE_UPDATE && t !== A.OVERWRITE_DELETE) return null;
  return BEHALF_RE.exec(String(e?.reason ?? ""))?.[1] ?? null;
}

// 隔離を勝手に解く操作か: 隔離中の人にロールを付ける・隔離ロールを外す・タイムアウトを解く / 隔離ロールの権限を変える・消す / FFBot のロールの権限を減らす
export function isUnquarantine(e, { users = [], role = null, botRole = null } = {}) {
  const t = Number(e?.action_type);
  const target = e?.target_id;
  if (t === A.MEMBER_ROLE_UPDATE && users.includes(target)) {
    if ((changeOf(e, "$add")?.new_value ?? []).length) return true;
    if (role && (changeOf(e, "$remove")?.new_value ?? []).some((r) => r.id === role)) return true;
  }
  if (t === A.MEMBER_UPDATE && users.includes(target)) {
    const c = changeOf(e, "communication_disabled_until");
    if (c && !c.new_value) return true;
  }
  if (role && target === role && (t === A.ROLE_DELETE || (t === A.ROLE_UPDATE && changeOf(e, "permissions")))) return true;
  if (botRole && target === botRole && t === A.ROLE_UPDATE) {
    const p = changeOf(e, "permissions");
    if (p && (big(p.old_value) & ~big(p.new_value)) !== 0n) return true;
  }
  return false;
}

// 監査ログの1件を、送る・保存する形に小さくする(変更は30件まで。2000文字を超える値は文字列にして切る)
export function slim(e) {
  const changes = (e.changes ?? []).slice(0, 30).map((c) => {
    const out = { key: c.key };
    for (const k of ["old_value", "new_value"]) {
      if (c[k] === undefined) continue;
      const s = JSON.stringify(c[k]) ?? "";
      out[k] = s.length > 2000 ? `${s.slice(0, 2000)}…` : c[k];
    }
    return out;
  });
  return { type: Number(e.action_type), target: e.target_id ?? null, changes, options: e.options ?? null };
}

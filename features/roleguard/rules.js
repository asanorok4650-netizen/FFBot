// ロール保護 の判定ルール。Gateway(Render)と Worker の両方から import する純粋な関数だけを置く(ほかのファイルを import しない)
// Gateway は監査ログのイベント(GUILD_AUDIT_LOG_ENTRY_CREATE)を受けるたびに、ここで「取り消すべき付与か」を決め、当てはまったときだけ Worker に送る
// このファイルを変えたら Gateway の再デプロイが必要(.github/workflows/deploy-gateway.yml の PATHS に入っている)

export const ADMIN = 1n << 3n; // 管理者権限

// 監査ログの種類(action_type)
const MEMBER_ROLE_UPDATE = 25;
const ROLE_CREATE = 30;
const ROLE_UPDATE = 31;

// FFBot 自身の操作のうち、取り消さないもの: Anti-Nuke の「隔離を解く」「巻き戻し」(オーナーか信頼するユーザーがボタンで行う、元に戻す操作)
// 理由の文は features/antinuke/quarantine.js release・restore.js が付ける(FFBot の操作の理由は FFBot しか付けられない)。
// ほかの FFBot の付与(/rr・認証など)は、管理者が設定したものなので取り消す(管理者が FFBot を使って付けられないように)
const ALLOWED_SELF = /^Anti-Nuke: (?:隔離の解除|巻き戻し) \(/;

const big = (v) => {
  try {
    return BigInt(v ?? 0);
  } catch {
    return 0n;
  }
};
const changeOf = (e, key) => (e.changes ?? []).find((c) => c.key === key);
export const hasAdmin = (perms) => (big(perms) & ADMIN) !== 0n;

// 保護するロールか。g: { r: 保護するロール, a: 管理者権限のロールも保護するか } / info: { perms, managed } か null(分からない)
// bot・連携サービスの管理ロールは、Discord が付けるもので外せないので対象にしない
export function isGuarded(g, id, info) {
  if (info?.managed) return false;
  return (g.r ?? []).includes(id) || Boolean(g.a && info && hasAdmin(info.perms));
}

// 監査ログの1件 → 取り消すもの。なければ null
//   { kind: "grant", target: 付けられた人, roles: [保護するロール] } … オーナー以外が人に保護するロールを付けた
//   { kind: "perm", role: ロール, old: 前の権限, new: 後の権限 }        … オーナー以外がロールに管理者権限を足した(管理者権限のロールも保護するときだけ)
// ctx: { ownerId, selfId, roleOf(ロールID) → { perms, managed } か null }
export function guardOf(e, g, { ownerId = null, selfId = null, roleOf = () => null } = {}) {
  const uid = e?.user_id;
  if (!g || !uid || uid === ownerId) return null;
  if (uid === selfId && ALLOWED_SELF.test(String(e.reason ?? ""))) return null;
  const t = Number(e.action_type);
  if (t === MEMBER_ROLE_UPDATE) {
    const roles = (changeOf(e, "$add")?.new_value ?? []).map((r) => r.id).filter((id) => isGuarded(g, id, roleOf(id)));
    return roles.length ? { kind: "grant", target: e.target_id, roles } : null;
  }
  if (g.a && (t === ROLE_CREATE || t === ROLE_UPDATE)) {
    const p = changeOf(e, "permissions");
    if (p && hasAdmin(p.new_value) && !hasAdmin(p.old_value)) return { kind: "perm", role: e.target_id, old: String(p.old_value ?? "0"), new: String(p.new_value) };
  }
  return null;
}

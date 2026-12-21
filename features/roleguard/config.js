// ロール保護 の設定(KV)
// KV: roleguard:cfg:<guild> = 設定
//     roleguard:guilds      = { [サーバーID]: Gateway に渡す設定(compile) }(オンのサーバーだけ。/internal/targets で1回読むだけで済むよう1キーにまとめる)
//     roleguard:dm:<guild>  = オーナーへの DM を送った目印(60秒で消える。DM を1分に1回までにする)

export const MAX_ROLES = 25;

export const DEFAULTS = {
  enabled: false,
  roles: [], // 保護するロール(オーナー以外が付けたら外す)
  admin: true, // 管理者権限を持つロールも、選ばなくても保護する(オーナー以外がロールに管理者権限を足したら、管理者権限を外す)
  ownerDm: true, // 取り消すたびにオーナーへ DM(1分に1回まで)
};

const cfgKey = (gid) => `roleguard:cfg:${gid}`;
const INDEX_KEY = "roleguard:guilds";

export async function loadRg(env, gid) {
  let s = {};
  try {
    s = JSON.parse((await env.KV.get(cfgKey(gid))) || "{}");
  } catch {}
  return { ...DEFAULTS, ...s };
}

// 保護するものがあるか(ロールを選んだか、管理者権限のロールを保護する)
export const guarding = (cfg) => cfg.roles.length > 0 || cfg.admin;

// Gateway に渡す形(rules.js guardOf の g): { r: 保護するロール, a: 管理者権限のロールも保護するか(1/0) }
export const compile = (cfg) => ({ r: cfg.roles, a: cfg.admin ? 1 : 0 });

export async function rgIndex(env) {
  try {
    const o = JSON.parse((await env.KV.get(INDEX_KEY)) || "{}");
    return o && typeof o === "object" ? o : {};
  } catch {
    return {};
  }
}

// 保存する。Gateway に渡す内容が変わったら一覧も更新して true を返す(Gateway に取り直しを頼むため)
export async function saveRg(env, gid, cfg) {
  await env.KV.put(cfgKey(gid), JSON.stringify(cfg));
  const idx = await rgIndex(env);
  const next = cfg.enabled && guarding(cfg) ? compile(cfg) : null;
  if (JSON.stringify(idx[gid] ?? null) === JSON.stringify(next)) return false;
  if (next) idx[gid] = next;
  else delete idx[gid];
  await env.KV.put(INDEX_KEY, JSON.stringify(idx));
  return true;
}

// オーナーへの DM を送ってよいか(送るなら目印を置く)。KV は厳密ではないので、同時に来たときは2通になることがある
export async function dmAllowed(env, gid) {
  const k = `roleguard:dm:${gid}`;
  if (await env.KV.get(k)) return false;
  await env.KV.put(k, "1", { expirationTtl: 60 });
  return true;
}

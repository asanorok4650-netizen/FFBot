// Botグループ(/secure panel のBotグループ)の設定(KV)
// KV: botgroup:cfg:<guild> = 設定
//     botgroup:guilds      = 自動付与がオンのサーバーIDの配列(Gatewayが転送前の絞り込みに、cronが同期の対象に使う。KV.list を使わずに済むよう1キーにまとめる)

export const DEFAULTS = {
  roleId: null, // 全botに付ける共通のBotロール(見た目・まとまり用。権限はなしを推奨)
  auto: true, // 新しく入ったbotに自動で付ける(Gatewayでリアルタイム、cronで1時間ごとに取りこぼしを拾う)
  known: [], // Botロールを付けた(付いているのを確認した)botのID。同じbotに何度も付け直さないため(手動で外したbotにも付け直さない)
};

const cfgKey = (gid) => `botgroup:cfg:${gid}`;
const GUILDS_KEY = "botgroup:guilds";

export async function loadBg(env, gid) {
  let s = {};
  try {
    s = JSON.parse((await env.KV.get(cfgKey(gid))) || "{}");
  } catch {}
  return { ...DEFAULTS, ...s };
}

// 自動付与が働く状態か
export const autoActive = (cfg) => Boolean(cfg.auto && cfg.roleId);

// 保存する。自動付与のオン・オフが変わったら、サーバーIDの一覧も更新して true を返す(Gatewayに取り直しを頼むため)
export async function saveBg(env, gid, cfg) {
  await env.KV.put(cfgKey(gid), JSON.stringify(cfg));
  const list = await activeGuilds(env);
  const on = autoActive(cfg);
  if (on === list.includes(gid)) return false;
  await env.KV.put(GUILDS_KEY, JSON.stringify(on ? [...list, gid] : list.filter((x) => x !== gid)));
  return true;
}

export async function activeGuilds(env) {
  try {
    const a = JSON.parse((await env.KV.get(GUILDS_KEY)) || "[]");
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}

// おまかせ導入で作るロール: 権限なし(見た目だけ)・メンバー一覧で別枠に表示・メンション不可
export const ROLE_BODY = { name: "Bot", permissions: "0", color: 0x99aab5, hoist: true, mentionable: false };

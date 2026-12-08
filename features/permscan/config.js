// 権限スキャン(/secure panel の権限スキャン)の設定(KV)と、高度な権限の一覧
// KV: permscan:cfg:<guild> = { excludeBots, exempt }
const b = (n) => 1n << BigInt(n);
export const ADMIN = b(3);

// 高度な権限。level: danger(🔴 乗っ取り・荒らしに直結)/ warn(🟠 悪用されると被害が大きい)
export const DANGER = [
  { bit: ADMIN, name: "管理者", level: "danger" },
  { bit: b(5), name: "サーバーの管理", level: "danger" },
  { bit: b(28), name: "ロールの管理", level: "danger" },
  { bit: b(29), name: "ウェブフックの管理", level: "danger" },
  { bit: b(2), name: "メンバーをBAN", level: "danger" },
  { bit: b(4), name: "チャンネルの管理", level: "warn" },
  { bit: b(1), name: "メンバーをキック", level: "warn" },
  { bit: b(40), name: "メンバーをタイムアウト", level: "warn" },
  { bit: b(13), name: "メッセージの管理", level: "warn" },
  { bit: b(17), name: "@everyone・全ロールにメンション", level: "warn" },
  { bit: b(30), name: "絵文字・スタンプの管理", level: "warn" },
  { bit: b(7), name: "監査ログを表示", level: "warn" },
  { bit: b(27), name: "ニックネームの管理", level: "warn" },
  { bit: b(24), name: "メンバーを移動", level: "warn" },
];
export const DANGER_ALL = DANGER.reduce((a, d) => a | d.bit, 0n);
export const MARK = { danger: "🔴", warn: "🟠" };

export const DEFAULTS = {
  excludeBots: true, // botの管理ロール(botを招待したときに自動で作られるロール)を対象外にする
  exempt: [], // 対象外にするロール(最大10)
};

const key = (gid) => `permscan:cfg:${gid}`;
export async function loadPc(env, gid) {
  let s = {};
  try {
    s = JSON.parse((await env.KV.get(key(gid))) || "{}");
  } catch {}
  return { ...DEFAULTS, ...s };
}
export const savePc = (env, gid, cfg) => env.KV.put(key(gid), JSON.stringify(cfg));

export const isBotRole = (r) => Boolean(r.tags?.bot_id);
export const dangerOf = (perms) => DANGER.filter((d) => (perms & d.bit) === d.bit);
export const namesOf = (bits) => DANGER.filter((d) => (bits & d.bit) === d.bit).map((d) => d.name);

// ロール一覧から、高度な権限を持つロールを上から順に返す: [{ role, perms, found, level, excluded }]
// excluded: botロール(除外オン)・対象外ロールは一覧には出すが、警告には数えない
export function scan(guild, cfg) {
  const out = [];
  for (const r of [...guild.roles].sort((x, y) => y.position - x.position)) {
    const perms = BigInt(r.permissions);
    const found = dangerOf(perms);
    if (!found.length) continue;
    const excluded = cfg.excludeBots && isBotRole(r) ? "bot" : cfg.exempt.includes(r.id) ? "exempt" : null;
    out.push({ role: r, perms, found, level: found.some((d) => d.level === "danger") ? "danger" : "warn", excluded });
  }
  return out;
}

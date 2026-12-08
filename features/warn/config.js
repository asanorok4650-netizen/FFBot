// 警告(/warn)の設定(KV)と、警告文の組み立て
// KV: warn:cfg:<guild> = 設定。警告の記録は D1 warnings(store.js)
import { str, colorOf } from "../../lib/ui.js";

export const DAY = 24 * 60 * 60_000;
export const MAX_POINTS = 5; // 1回の警告の重さの上限
export const MAX_LEVEL = 25; // 自動処分を設定できるレベルの上限(セレクトメニューの選択肢は25個まで)
export const MAX_TEMPLATES = 25; // 理由のテンプレート(入力候補は25個まで)

// レベルに達したときの自動処分(メニューの選択肢)。値は "<種類>" か "<種類>:<秒>"
export const ACTIONS = [
  { value: "timeout:600", label: "タイムアウト 10分", kind: "timeout", sec: 600 },
  { value: "timeout:3600", label: "タイムアウト 1時間", kind: "timeout", sec: 3600 },
  { value: "timeout:86400", label: "タイムアウト 1日", kind: "timeout", sec: 86400 },
  { value: "timeout:604800", label: "タイムアウト 7日", kind: "timeout", sec: 604800 },
  { value: "timeout:2419200", label: "タイムアウト 28日(最大)", kind: "timeout", sec: 2419200 },
  { value: "kick", label: "キック", kind: "kick" },
  { value: "ban:0", label: "BAN(過去の投稿は残す)", kind: "ban", sec: 0 },
  { value: "ban:86400", label: "BAN(直近24時間の投稿も削除)", kind: "ban", sec: 86400 },
];
export const actionOf = (v) => ACTIONS.find((a) => a.value === v) ?? null;

export const MAX_WARN_ROLES = 10;

// 申し立て中ロールが拒否する権限(タイムアウトと同じく、読めるが発言できない): 送信・リアクション・スレッドの作成・スレッドでの送信・ボイスの接続
export const APPEAL_DENY = (1n << 11n) | (1n << 6n) | (1n << 35n) | (1n << 36n) | (1n << 38n) | (1n << 20n);

export const DEFAULTS = {
  warnRoles: [], // 警告できるロール(空なら「メンバーをタイムアウト」を持つ人。管理者はいつでも可)
  appeal: false, // 警告文に「異議を申し立てる」ボタンを付ける(appeal.js)
  appealRoleId: null, // 申し立て中ロール(タイムアウトを解除する代わりに付けて、発言を止める)
  logChannelId: null, // 警告の記録の送信先(未設定なら /secure panel のセキュリティログ)
  post: true, // 警告文を、警告したチャンネルに投稿する(対象の人をメンション)
  dm: true, // 警告文を、本人にDMでも送る
  expireDays: 30, // この日数が過ぎた警告はレベルに数えない(0 = 無期限)
  defaultPoints: 1, // 重さを指定しなかったとき(テンプレートにもないとき)の点数
  title: "⚠️ 警告",
  body: "{user} さん、サーバーのルールに反する行為が確認されたため、警告します。\n警告が重なると、タイムアウトなどの処分が自動で行われます。",
  color: "#F0B232",
  // 警告レベルが at に達したときの処分(レベルが上がって at をまたいだときに1回だけ。複数またいだら一番上の処分)
  steps: [
    { at: 3, action: "timeout:3600" },
    { at: 5, action: "timeout:86400" },
    { at: 7, action: "kick" },
  ],
  templates: [
    { reason: "スパム・連投", points: 1 },
    { reason: "荒らし行為", points: 2 },
    { reason: "暴言・誹謗中傷", points: 2 },
    { reason: "差別的な発言", points: 3 },
  ],
};

const cfgKey = (gid) => `warn:cfg:${gid}`;

export async function loadWc(env, gid) {
  let s = {};
  try {
    s = JSON.parse((await env.KV.get(cfgKey(gid))) || "{}");
  } catch {}
  return { ...DEFAULTS, ...s };
}
export const saveWc = (env, gid, cfg) => env.KV.put(cfgKey(gid), JSON.stringify(cfg));

// 有効期限の基準時刻(これ以降の警告だけ数える)
export const sinceOf = (cfg, now = Date.now()) => (cfg.expireDays > 0 ? now - cfg.expireDays * DAY : 0);

export const clampPoints = (n, fallback = 1) => {
  const v = Math.floor(Number(n));
  return Number.isFinite(v) && v >= 1 ? Math.min(v, MAX_POINTS) : fallback;
};

// 重さが指定されなかったときの点数: テンプレートと同じ理由ならその点数、なければ既定
export const pointsFor = (cfg, reason, points) =>
  points != null ? clampPoints(points, cfg.defaultPoints) : (cfg.templates.find((t) => t.reason === reason)?.points ?? cfg.defaultPoints);

// レベルが prev → level に上がったときの処分(またいだ段のうち一番上)。なければ null
export function stepFor(cfg, prev, level) {
  const hit = cfg.steps.filter((s) => s.at > prev && s.at <= level).sort((a, b) => b.at - a.at)[0];
  return hit ? { at: hit.at, ...actionOf(hit.action) } : null;
}
// 次の処分(level より上で一番近い段)。なければ null
export function nextStep(cfg, level) {
  const s = cfg.steps.filter((x) => x.at > level).sort((a, b) => a.at - b.at)[0];
  return s ? { at: s.at, ...actionOf(s.action) } : null;
}
export const stepsText = (cfg) =>
  cfg.steps.length ? [...cfg.steps].sort((a, b) => a.at - b.at).map((s) => `Lv.${s.at} → ${actionOf(s.action)?.label ?? s.action}`).join(" / ") : "なし";

// ---------- テンプレート(パネルのモーダルでは「理由 | 点数」を1行ずつ) ----------
export const templatesToText = (list) => list.map((t) => `${t.reason} | ${t.points}`).join("\n");
export function parseTemplates(text, defaultPoints) {
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    const m = line.match(/^(.*?)(?:[|｜]\s*(\d+)\s*)?$/);
    const reason = str(m?.[1]).slice(0, 100);
    if (!reason || out.some((t) => t.reason === reason)) continue;
    out.push({ reason, points: clampPoints(m?.[2], defaultPoints) });
  }
  return out.slice(0, MAX_TEMPLATES);
}

// ---------- 警告文 ----------
// 本文の {user} {level} {points} {reason} {action} を置き換える
const fill = (s, v) => String(s ?? "").replace(/\{(user|level|points|reason|action)\}/g, (_, k) => v[k]);

// 警告文(チャンネル・DM共通)。対象のメンション・警告レベル・理由は、文面の設定にかかわらず必ず入れる
// w: { userId, level, points, reason, action(処分の表示名 or ""), link?, next?(次の処分の文), guildName?(DM用) }
export function warningMessage(cfg, w) {
  const v = { user: `<@${w.userId}>`, level: String(w.level), points: String(w.points), reason: w.reason, action: w.action || "なし" };
  const fields = [
    { name: "対象", value: `<@${w.userId}>`, inline: true },
    { name: "警告レベル", value: `Lv.${w.level}(今回 +${w.points}点)`, inline: true },
    { name: "理由", value: w.reason.slice(0, 1000) },
  ];
  if (w.action) fields.push({ name: "処分", value: w.action });
  if (w.next) fields.push({ name: "次の処分", value: w.next });
  if (w.link) fields.push({ name: "対象のメッセージ", value: w.link });
  return {
    content: `<@${w.userId}>`,
    allowed_mentions: { users: [w.userId] },
    embeds: [
      {
        title: fill(cfg.title, v).slice(0, 256) || "⚠️ 警告",
        description: fill(cfg.body, v).slice(0, 2000) || undefined,
        color: colorOf(cfg.color),
        fields,
        ...(w.guildName ? { footer: { text: `${w.guildName} からの警告` } } : {}),
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

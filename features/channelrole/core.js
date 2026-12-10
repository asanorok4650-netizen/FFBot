// /channelrole の共通部分: 権限ビット、チャンネルの取得、権限の上書き(permission overwrite)の設定
// /channelrole のパネル(panel)と /permsim のパネルから使う
import { dc } from "../../lib/discord.js";


// 権限ビット(Discordの権限は64ビットなので BigInt で扱う)
export const P = {
  VIEW: 1n << 10n,
  SEND: 1n << 11n,
  HISTORY: 1n << 16n,
  CONNECT: 1n << 20n,
  SPEAK: 1n << 21n,
  CREATE_PUBLIC: 1n << 35n,
  CREATE_PRIVATE: 1n << 36n,
  SEND_IN_THREADS: 1n << 38n,
};
const bits = (...x) => x.reduce((a, b) => a | b, 0n);

// モードごとの設定 { allow: 許可するビット, deny: 拒否するビット }
const TEXT = {
  allow: { allow: bits(P.VIEW, P.HISTORY, P.SEND, P.SEND_IN_THREADS), deny: 0n },
  "read-only": { allow: bits(P.VIEW, P.HISTORY), deny: bits(P.SEND, P.SEND_IN_THREADS, P.CREATE_PUBLIC, P.CREATE_PRIVATE) },
  deny: { allow: 0n, deny: P.VIEW },
};
const VOICE = {
  allow: { allow: bits(P.VIEW, P.CONNECT, P.SPEAK), deny: 0n },
  "read-only": { allow: bits(P.VIEW, P.CONNECT), deny: P.SPEAK },
  deny: { allow: 0n, deny: bits(P.VIEW, P.CONNECT) },
};
const merge = (a, b) => Object.fromEntries(Object.keys(a).map((k) => [k, { allow: a[k].allow | b[k].allow, deny: a[k].deny | b[k].deny }]));
const CATEGORY = merge(TEXT, VOICE);

// チャンネルの種類(4=カテゴリ, 2=ボイス, 13=ステージ, それ以外=テキスト系)に合わせたモード
export const modesOf = (type) => (type === 4 ? CATEGORY : type === 2 || type === 13 ? VOICE : TEXT);
// このコマンドが扱うビットすべて(これ以外のビットは触らない)
export const managedOf = (modes) => Object.values(modes).reduce((m, x) => m | x.allow | x.deny, 0n);

export const LABEL = { allow: "allow(見る・送信)", "read-only": "read-only(見るのみ)", deny: "deny(非表示)", reset: "reset(元に戻す)" };
export const MEANING = {
  allow: "見られる・送信できる(ボイスは接続・発言)",
  "read-only": "見られるが送信・スレッド作成はできない(ボイスは接続できるが発言不可)",
  deny: "見えない(ボイスは接続も不可)",
  reset: "このコマンドで変える権限を、サーバー全体の設定に戻しました",
};
// パネルのモードメニューの選択肢
export const MODE_OPTIONS = [
  { label: "allow", value: "allow", description: "見られる・送信できる(ボイスは接続・発言)" },
  { label: "read-only", value: "read-only", description: "見られるが送信できない(ボイスは発言不可)" },
  { label: "deny", value: "deny", description: "見えない" },
  { label: "reset", value: "reset", description: "このコマンドで変える権限を元に戻す" },
];

// 実行した人に「チャンネルの管理」と「ロールの管理」の両方(または管理者権限)があるか
// 変更を実際に行うのはbotなので、実行した人自身の権限をここで確認する(管理権限の踏み台にされないように)
export const allowed = (i) => {
  const p = BigInt(i.member?.permissions ?? 0);
  return (p & 8n) !== 0n || ((p & (1n << 4n)) !== 0n && (p & (1n << 28n)) !== 0n);
};

export const findOw = (ch, id) => ch.permission_overwrites?.find((o) => o.id === id);

// 書き込んだ上書きを、手元のチャンネル情報にも反映する(同じ処理の中で、同じチャンネルを続けて見るときに、書き込み済みを判断できるように)
function remember(ch, id, type, allow, deny) {
  const rest = (ch.permission_overwrites ?? []).filter((o) => o.id !== id);
  ch.permission_overwrites = allow === 0n && deny === 0n ? rest : [...rest, { id, type, allow: String(allow), deny: String(deny) }];
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 監査ログに残す理由を付けて、上書きを設定する(allow と deny がどちらも 0 なら上書き自体を消す)
// レート制限(429)のときは待って数回やり直す
export async function setOverwrite(env, chId, id, type, allow, deny, reason) {
  const empty = allow === 0n && deny === 0n;
  for (let n = 0; n < 3; n++) {
    const r = await dc(env, `/channels/${chId}/permissions/${id}`, {
      method: empty ? "DELETE" : "PUT",
      headers: { "X-Audit-Log-Reason": encodeURIComponent(reason) },
      ...(empty ? {} : { body: JSON.stringify({ type, allow: String(allow), deny: String(deny) }) }),
    });
    if (r.status === 429) {
      const wait = (await r.json().catch(() => ({}))).retry_after ?? 1;
      await sleep(Math.min(wait, 5) * 1000);
      continue;
    }
    return r.ok || (empty && r.status === 404) ? { ok: true } : { ok: false, status: r.status };
  }
  return { ok: false, status: 429 };
}

// サーバーのチャンネルをまとめて取得する(種類と、現在の権限の上書きを見るため)。{ byId: Map<チャンネルID, チャンネル> } か { error: status }
// チャンネルごとに取得するより、一度に何件選ばれていてもDiscord APIの呼び出しが1回で済む
export async function loadChannels(env, gid) {
  const r = await dc(env, `/guilds/${gid}/channels`);
  if (!r.ok) return { error: r.status };
  return { byId: new Map((await r.json()).map((ch) => [ch.id, ch])) };
}

export const loadFail = (status) =>
  status === 404
    ? "チャンネルが見つかりませんでした。削除されたか、botにそのチャンネルの「チャンネルを見る」権限がない可能性があります。"
    : status === 403
      ? "チャンネル一覧を取得できませんでした。botの権限を確認してください。"
      : `チャンネルを取得できませんでした(${status})。`;

export const setFail = (status) =>
  status === 403
    ? "設定できませんでした(403)。botに「ロールの管理」権限があるか、さらに、bot自身が持っていない権限(メッセージ送信など)は付与できないことを確認してください。"
    : `設定できませんでした(${status})。`;

// botがそのロールを持っているか(一括適用の間は memo に覚えて、取得は1回だけにする)
async function botHasRole(env, i, roleId, memo) {
  if (!memo.botRoles) {
    const r = await dc(env, `/guilds/${i.guild_id}/members/${i.application_id}`);
    memo.botRoles = r.ok ? (await r.json()).roles : [];
  }
  return memo.botRoles.includes(roleId);
}

// 1つのチャンネル×1つのロール(type 0)またはメンバー(type 1)にモードを適用する。成功なら { ok: true, botNote }、失敗なら { ok: false, error }
// source は監査ログの理由に使うコマンド名(/permsim のパネルからも使う)
export async function applyMode(i, env, ch, roleId, mode, memo = {}, { type = 0, source = "/channelrole" } = {}) {
  const gid = i.guild_id;
  const modes = modesOf(ch.type);
  const m = mode === "reset" ? { allow: 0n, deny: 0n } : modes[mode];
  if (!m) return { ok: false, error: "未対応のモードです。" };
  const managed = managedOf(modes);
  // 末尾の ID は Anti-Nuke が「誰の代わりに変えたか」を知るのに使う(features/antinuke/rules.js onBehalfOf。形を変えるときはそちらも)
  const reason = `${source} ${mode} (${i.member.user.username}, ${i.member.user.id})`;

  // deny で、@everyone やbotが持っているロールを見えなくすると、bot自身もそのチャンネルを見られなくなって、あとから直せなくなるおそれがある。
  // 先にbot自身のメンバー別の上書きで、見る権限を確保しておく
  // (すでに見る権限を許可していれば書き込まない。同じチャンネルで複数のロールを deny するときも、書き込むのは1回だけ)
  let botNote = false;
  if (mode === "deny" && type === 0 && (roleId === gid || (await botHasRole(env, i, roleId, memo)))) {
    const ob = findOw(ch, i.application_id);
    const a0 = BigInt(ob?.allow ?? 0);
    const d0 = BigInt(ob?.deny ?? 0);
    if ((a0 & P.VIEW) === 0n || (d0 & P.VIEW) !== 0n) {
      const r = await setOverwrite(env, ch.id, i.application_id, 1, a0 | P.VIEW, d0 & ~P.VIEW, reason);
      if (!r.ok) return { ok: false, error: setFail(r.status) };
      remember(ch, i.application_id, 1, a0 | P.VIEW, d0 & ~P.VIEW);
      botNote = true;
    }
  }

  // このコマンドが扱うビットだけを入れ替え、ほかのビット(リアクション・ファイル添付など)は元のまま残す
  const old = findOw(ch, roleId);
  const a0 = BigInt(old?.allow ?? 0);
  const d0 = BigInt(old?.deny ?? 0);
  const allow = (a0 & ~managed) | m.allow;
  const deny = (d0 & ~managed) | m.deny;
  // 今と同じなら書き込まない(上書きがないチャンネルの reset も含む)
  if (allow === a0 && deny === d0) return { ok: true, botNote };
  const r = await setOverwrite(env, ch.id, roleId, type, allow, deny, reason);
  if (!r.ok) return { ok: false, error: setFail(r.status) };
  remember(ch, roleId, type, allow, deny);
  return { ok: true, botNote };
}

// 現在の状態を行にする。onlyIds を指定すると、そのロールだけ(設定がないものも表示)、省略すると、このコマンドが扱う権限を含む上書きすべて
export function describeOverwrites(ch, gid, onlyIds = null) {
  const modes = modesOf(ch.type);
  const managed = managedOf(modes);
  const status = (ow) => {
    const a = BigInt(ow?.allow ?? 0) & managed;
    const d = BigInt(ow?.deny ?? 0) & managed;
    if (a === 0n && d === 0n) return null;
    const hit = Object.entries(modes).find(([, m]) => m.allow === a && m.deny === d)?.[0];
    return hit ? LABEL[hit] : "カスタム(Discordのチャンネル設定で詳細を確認)";
  };
  const who = (ow) => (ow.id === gid ? "@everyone" : ow.type === 0 ? `<@&${ow.id}>` : `<@${ow.id}>`);

  if (onlyIds?.length) {
    return onlyIds.map((id) => `${id === gid ? "@everyone" : `<@&${id}>`}: ${status(findOw(ch, id)) ?? "設定なし(サーバー全体の権限に従う)"}`);
  }
  return (ch.permission_overwrites ?? []).flatMap((ow) => {
    const s = status(ow);
    return s ? [`${who(ow)}: ${s}`] : [];
  });
}

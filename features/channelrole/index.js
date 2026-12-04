// /channelrole カテゴリ: チャンネルごとに、ロールが「見られる・送信できる(allow)」「見られるが送信できない(read-only)」「見えない(deny)」を設定する
// 実体はチャンネルの「権限の上書き(permission overwrite)」。このコマンドが扱う権限ビット(見る・送信・スレッド・接続・発言)だけを変えて、他の上書きはそのまま残す
// 保存先は不要(Discordのチャンネル設定がそのまま正本)
import { dc } from "../../lib/discord.js";
import { json, reply } from "../../lib/interactions.js";

export { command } from "./command.js";

const API = "https://discord.com/api/v10";

// 権限ビット(Discordの権限は64ビットなので BigInt で扱う)
const P = {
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
const modesOf = (type) => (type === 4 ? CATEGORY : type === 2 || type === 13 ? VOICE : TEXT);
// このコマンドが扱うビットすべて(これ以外のビットは触らない)
const managedOf = (modes) => Object.values(modes).reduce((m, x) => m | x.allow | x.deny, 0n);

const LABEL = { allow: "allow(見る・送信)", "read-only": "read-only(見るのみ)", deny: "deny(非表示)", reset: "reset(元に戻す)" };
const MEANING = {
  allow: "見られる・送信できる(ボイスは接続・発言)",
  "read-only": "見られるが送信・スレッド作成はできない(ボイスは接続できるが発言不可)",
  deny: "見えない(ボイスは接続も不可)",
  reset: "このコマンドで変える権限を、サーバー全体の設定に戻しました",
};

// 実行した人に「チャンネルの管理」と「ロールの管理」の両方(または管理者権限)があるか
// コマンドを実際に変えるのはbotなので、実行した人自身の権限をここで確認する(管理権限の踏み台にされないように)
const allowed = (i) => {
  const p = BigInt(i.member?.permissions ?? 0);
  return (p & 8n) !== 0n || ((p & (1n << 4n)) !== 0n && (p & (1n << 28n)) !== 0n);
};

const findOw = (ch, id) => ch.permission_overwrites?.find((o) => o.id === id);

// 監査ログに残す理由を付けて、上書きを設定する(allow と deny がどちらも 0 なら上書き自体を消す)
async function setOverwrite(env, chId, id, type, allow, deny, reason) {
  const empty = allow === 0n && deny === 0n;
  const r = await fetch(`${API}/channels/${chId}/permissions/${id}`, {
    method: empty ? "DELETE" : "PUT",
    headers: { Authorization: `Bot ${env.DISCORD_TOKEN}`, "Content-Type": "application/json", "X-Audit-Log-Reason": encodeURIComponent(reason) },
    ...(empty ? {} : { body: JSON.stringify({ type, allow: String(allow), deny: String(deny) }) }),
  });
  return r.ok || (empty && r.status === 404) ? { ok: true } : { ok: false, status: r.status };
}

// 3秒を超えそうな処理は、先に「考え中」を返して、あとから本文を書き換える
function deferred(i, ctx, fn) {
  ctx.waitUntil(
    (async () => {
      let msg;
      try {
        msg = await fn();
      } catch (e) {
        msg = `失敗しました（${e.message}）`;
      }
      await fetch(`${API}/webhooks/${i.application_id}/${i.token}/messages/@original`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: String(msg).slice(0, 1900), allowed_mentions: { parse: [] } }),
      });
    })()
  );
  return json({ type: 5, data: { flags: 64 } });
}

export async function handleCommand(i, env, ctx) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  if (!allowed(i)) return reply("このコマンドには、「チャンネルの管理」と「ロールの管理」の両方(または管理者権限)が必要です。");

  const sub = i.data.options?.[0];
  const o = Object.fromEntries((sub?.options ?? []).map((x) => [x.name, x.value]));
  switch (sub?.name) {
    case "set":
      return deferred(i, ctx, () => setRole(i, env, o));
    case "show":
      return deferred(i, ctx, () => show(i, env, o));
    default:
      return reply("未対応のコマンドです。");
  }
}

// チャンネルを取得する(種類と、現在の権限の上書きを見るため)。このサーバーのチャンネルでなければ null
async function loadChannel(env, gid, chId) {
  const r = await dc(env, `/channels/${chId}`);
  if (!r.ok) return { error: r.status };
  const ch = await r.json();
  return ch.guild_id === gid ? { ch } : { error: 404 };
}

const loadFail = (status) =>
  status === 403 ? "チャンネルを見られませんでした。botにそのチャンネルの「チャンネルを見る」権限があるか確認してください。" : `チャンネルを取得できませんでした(${status})。`;

const setFail = (status) =>
  status === 403
    ? "設定できませんでした(403)。botに「ロールの管理」権限があるか、さらに、bot自身が持っていない権限(メッセージ送信など)は付与できないことを確認してください。"
    : `設定できませんでした(${status})。`;

async function setRole(i, env, o) {
  const gid = i.guild_id;
  const roleId = o.role;
  const mode = o.mode;
  const { ch, error } = await loadChannel(env, gid, o.channel);
  if (!ch) return loadFail(error);

  const modes = modesOf(ch.type);
  const managed = managedOf(modes);
  const m = mode === "reset" ? { allow: 0n, deny: 0n } : modes[mode];
  if (!m) return "未対応のモードです。";
  const reason = `/channelrole ${mode} (${i.member.user.username})`;

  // deny で、@everyone やbotが持っているロールを見えなくすると、bot自身もそのチャンネルを見られなくなって、あとから直せなくなるおそれがある。
  // 先にbot自身のメンバー別の上書きで、見る権限を確保しておく
  let botNote = "";
  if (mode === "deny") {
    let affectsBot = roleId === gid;
    if (!affectsBot) {
      const mr = await dc(env, `/guilds/${gid}/members/${i.application_id}`);
      affectsBot = mr.ok && (await mr.json()).roles.includes(roleId);
    }
    if (affectsBot) {
      const ob = findOw(ch, i.application_id);
      const res = await setOverwrite(env, ch.id, i.application_id, 1, BigInt(ob?.allow ?? 0) | P.VIEW, BigInt(ob?.deny ?? 0) & ~P.VIEW, reason);
      if (!res.ok) return setFail(res.status);
      botNote = "\n※ bot自身がこのチャンネルを見られなくならないよう、bot用の閲覧許可も付けました。";
    }
  }

  // このコマンドが扱うビットだけを入れ替え、ほかのビット(リアクション・ファイル添付など)は元のまま残す
  const old = findOw(ch, roleId);
  const allow = (BigInt(old?.allow ?? 0) & ~managed) | m.allow;
  const deny = (BigInt(old?.deny ?? 0) & ~managed) | m.deny;
  const res = await setOverwrite(env, ch.id, roleId, 0, allow, deny, reason);
  if (!res.ok) return setFail(res.status);

  return `<#${ch.id}> の <@&${roleId}> を ${LABEL[mode]} にしました。\n${MEANING[mode]}${ch.type === 4 ? "\n※ カテゴリの設定は、「カテゴリと同期」しているチャンネルにも反映されます。" : ""}${botNote}`;
}

// チャンネルのロール別の状態を一覧にする(このコマンドが扱う権限を含む上書きだけ)
async function show(i, env, o) {
  const { ch, error } = await loadChannel(env, i.guild_id, o.channel);
  if (!ch) return loadFail(error);

  const modes = modesOf(ch.type);
  const managed = managedOf(modes);
  const lines = [];
  for (const ow of ch.permission_overwrites ?? []) {
    const a = BigInt(ow.allow) & managed;
    const d = BigInt(ow.deny) & managed;
    if (a === 0n && d === 0n) continue; // このコマンドが扱う権限を含まない上書き
    const hit = Object.entries(modes).find(([, m]) => m.allow === a && m.deny === d)?.[0];
    const who = ow.id === i.guild_id ? "@everyone" : ow.type === 0 ? `<@&${ow.id}>` : `<@${ow.id}>`;
    lines.push(`${who}: ${hit ? LABEL[hit] : "カスタム(Discordのチャンネル設定で詳細を確認)"}`);
  }
  return lines.length ? [`<#${ch.id}> のロール別の権限:`, ...lines].join("\n") : `<#${ch.id}> には、このコマンドで設定される権限の上書きはありません。`;
}

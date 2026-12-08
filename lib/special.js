// 特殊なチャンネル(認証・チケット作成・ハニーポット)の権限の自動設定
// 間違えて普通のチャンネルを選んだときに変えてしまわないよう、自動のとき(force でないとき)は、人の投稿があるチャンネルには設定しない
// rules: [{ id, type(0=ロール / 1=メンバー), allow, deny, clear }](BigInt)。指定したビットだけを変え、ほかの権限の上書きはそのまま残す
//   allow: 許可にする / deny: 拒否にする / clear: 許可・拒否のどちらも外す(上の設定に従う)
import { dc } from "./discord.js";

const b = (n) => 1n << BigInt(n);
export const BIT = {
  ADD_REACTIONS: b(6),
  VIEW: b(10),
  SEND: b(11),
  MANAGE_MESSAGES: b(13),
  EMBED: b(14),
  HISTORY: b(16),
  CREATE_PUBLIC: b(35),
  CREATE_PRIVATE: b(36),
  SEND_IN_THREADS: b(38),
};
// 「喋る」にあたる権限(送信・リアクション・スレッド)
export const TALK = BIT.SEND | BIT.ADD_REACTIONS | BIT.CREATE_PUBLIC | BIT.CREATE_PRIVATE | BIT.SEND_IN_THREADS;
// botがパネル・警告文を出すのに要る権限
export const BOT_POST = BIT.VIEW | BIT.SEND | BIT.EMBED | BIT.HISTORY;

// チャンネル作成時の permission_overwrites にする
export const toOverwrites = (rules) => rules.map((r) => ({ id: r.id, type: r.type, allow: String(r.allow ?? 0n), deny: String(r.deny ?? 0n) }));

// 直近20件に人(bot以外)の普通の投稿があるか。読めないときは false(設定のほうで失敗を伝える)
async function hasHumanPosts(env, channelId) {
  const r = await dc(env, `/channels/${channelId}/messages?limit=20`);
  if (!r.ok) return false;
  return (await r.json()).some((m) => !m.author?.bot && (m.type === 0 || m.type === 19));
}

// 既存のチャンネルに当てる。変わる上書きだけ書き込む(botの分を先に並べておくと、@everyone を隠しても途中で見えなくならない)
// 戻り値: { ok, status, changed, skipped(人の投稿があったので設定しなかった) }
// channel: 取得済みのチャンネル(GET /guilds/{id}/channels の1件)。渡せばチャンネルの取得を省く(複数のチャンネルに当てるときは、一覧の1回で済む)
export async function applyRules(env, channelId, rules, reason, { force = false, channel = null } = {}) {
  if (!force && (await hasHumanPosts(env, channelId))) return { ok: true, skipped: true, changed: 0 };
  let ch = channel;
  if (!ch) {
    const r = await dc(env, `/channels/${channelId}`);
    if (!r.ok) return { ok: false, status: r.status, changed: 0 };
    ch = await r.json();
  }
  const headers = { "X-Audit-Log-Reason": encodeURIComponent(reason) };
  let changed = 0;
  for (const rule of rules) {
    const cur = (ch.permission_overwrites ?? []).find((o) => o.id === rule.id);
    const a0 = BigInt(cur?.allow ?? 0);
    const d0 = BigInt(cur?.deny ?? 0);
    const allow = rule.allow ?? 0n;
    const deny = rule.deny ?? 0n;
    const clear = rule.clear ?? 0n;
    const a1 = (a0 & ~deny & ~clear) | allow;
    const d1 = (d0 & ~allow & ~clear) | deny;
    if (a1 === a0 && d1 === d0) continue;
    const path = `/channels/${channelId}/permissions/${rule.id}`;
    const res =
      a1 === 0n && d1 === 0n
        ? await dc(env, path, { method: "DELETE", headers })
        : await dc(env, path, { method: "PUT", headers, body: JSON.stringify({ type: rule.type, allow: String(a1), deny: String(d1) }) });
    if (!res.ok && res.status !== 404) return { ok: false, status: res.status, changed };
    changed++;
  }
  return { ok: true, changed };
}

// 結果の文。what は設定の中身(例: 「誰も発言できない」)
export function rulesNote(res, channelId, what) {
  if (res.skipped) return `ℹ️ <#${channelId}> には人の投稿があるため、権限は自動設定しませんでした(普通のチャンネルを変えてしまわないため)。設定するなら「🔒 チャンネルの権限」を押してください(${what})。`;
  if (res.ok) return `🔒 <#${channelId}> の権限: ${what}${res.changed ? "(設定しました)" : "(設定済み)"}`;
  return `⚠️ <#${channelId}> の権限を設定できませんでした(${res.status})。botの「ロールの管理」権限と、そのチャンネルでbotが「チャンネルを見る」「メッセージを送信」などを持っているか確認してください。`;
}

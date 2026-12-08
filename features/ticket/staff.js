// 対応ロールを変えたときに、ticket-log と開いているチケットの閲覧権限を付け替える
// 新しいロール: 権限の上書きに PERM(見る・送信など)を足す / 前のロール: PERM の分だけ外す(管理者が別に足した権限は残す。空になったら上書きごと消す)
// チャンネル一覧は1回だけ取る(GET /guilds/{id}/channels)。開いているチケットは「ticket- で始まる名前」かつ「チケット: で始まるトピック」で見分ける
import { dc } from "../../lib/discord.js";
import { PERM } from "./config.js";

const MAX_CHANNELS = 20; // 1チャンネルで最大2回呼ぶので(付与済み・上書きなしなら呼ばない)、Discord APIの呼び出し回数の上限(無料プランは1回の処理で約50回)に収める

const isTicket = (c) => c.type === 0 && c.name?.startsWith("ticket-") && c.topic?.startsWith("チケット: ");

// 結果の文を返す
export async function syncStaffRole(env, gid, cfg, oldId, newId, who) {
  if (oldId === newId) return "";
  const r = await dc(env, `/guilds/${gid}/channels`);
  if (!r.ok) return `⚠️ チャンネル一覧を取得できなかったため、閲覧権限は更新していません(${r.status})。`;
  const channels = await r.json();
  const targets = channels.filter((c) => c.id === cfg.logChannelId || isTicket(c));
  const log = targets.find((c) => c.id === cfg.logChannelId);
  const tickets = targets.filter((c) => c !== log);
  const list = [...(log ? [log] : []), ...tickets].slice(0, MAX_CHANNELS);

  const headers = { "X-Audit-Log-Reason": encodeURIComponent(`/secure panel(チケット): 対応ロール変更 (${who})`) };
  const perm = BigInt(PERM);
  const ow = (c, id) => (c.permission_overwrites ?? []).find((o) => o.id === id);
  let ok = 0;
  let ng = 0;
  for (const c of list) {
    let good = true;
    if (newId) {
      const cur = ow(c, newId);
      const a0 = BigInt(cur?.allow ?? 0);
      const d0 = BigInt(cur?.deny ?? 0);
      // すでに PERM を全部許可している(拒否もない)チャンネルには書き込まない
      if ((a0 & perm) !== perm || (d0 & perm) !== 0n) {
        const res = await dc(env, `/channels/${c.id}/permissions/${newId}`, { method: "PUT", headers, body: JSON.stringify({ type: 0, allow: (a0 | perm).toString(), deny: (d0 & ~perm).toString() }) });
        good &&= res.ok;
      }
    }
    const prev = oldId && ow(c, oldId);
    if (prev) {
      const allow = BigInt(prev.allow) & ~perm;
      const deny = BigInt(prev.deny);
      const res =
        allow === 0n && deny === 0n
          ? await dc(env, `/channels/${c.id}/permissions/${oldId}`, { method: "DELETE", headers })
          : await dc(env, `/channels/${c.id}/permissions/${oldId}`, { method: "PUT", headers, body: JSON.stringify({ type: 0, allow: allow.toString(), deny: deny.toString() }) });
      good &&= res.ok || res.status === 404;
    }
    good ? ok++ : ng++;
  }

  const what = [log ? "ログチャンネル" : "", tickets.length ? `開いているチケット${tickets.length}件` : ""].filter(Boolean).join("と");
  if (!list.length) return "";
  return [
    `✅ ${what}の閲覧権限を、${newId ? `<@&${newId}>` : "対応ロールなし"}に合わせて更新しました${ng ? `(${ok}件成功・${ng}件失敗。botの「ロールの管理」「チャンネルの管理」権限と、ロールの位置を確認してください)` : ""}。`,
    targets.length > MAX_CHANNELS ? `⚠️ 対象が多いため、${MAX_CHANNELS}件だけ更新しました。` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

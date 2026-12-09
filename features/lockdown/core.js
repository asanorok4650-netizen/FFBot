// ロックダウンの処理本体。1回の呼び出しでDiscord APIを limit 回まで使って、できるところまで進める(残りはcronが毎分続ける)
//   ロック: 各チャンネルの @everyone の上書きで、bits の権限を拒否する(ほかの権限はそのまま)
//   解除: bits の権限だけを、ロック前の状態に戻す(ロック中に管理者が変えたほかの権限は残す)
import { dc, send } from "../../lib/discord.js";
import { secureLog } from "../secure/store.js";
import { loadLc, POSTABLE, describeBits } from "./config.js";
import { acquire, release, nextRows, markRows, abortRows, finishIfDone, counts } from "./store.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// @everyone の上書きを書く(allow・deny がどちらも 0 で、元々上書きがなかったなら消す)。レート制限(429)は待って数回やり直す
async function writeOverwrite(env, chId, gid, allow, deny, removeIfEmpty, reason) {
  const empty = removeIfEmpty && allow === 0n && deny === 0n;
  for (let n = 0; n < 3; n++) {
    const r = await dc(env, `/channels/${chId}/permissions/${gid}`, {
      method: empty ? "DELETE" : "PUT",
      headers: { "X-Audit-Log-Reason": encodeURIComponent(reason) },
      ...(empty ? {} : { body: JSON.stringify({ type: 0, allow: String(allow), deny: String(deny) }) }),
    });
    if (r.status !== 429) return r.ok || (empty && r.status === 404) ? "ok" : r.status === 404 ? "gone" : "failed";
    const wait = (await r.json().catch(() => ({}))).retry_after ?? 1;
    await sleep(Math.min(wait, 5) * 1000);
  }
  return "failed";
}

// limit: このときに使ってよいDiscord APIの回数。実際に使った回数を返す
export async function step(env, gid, limit) {
  if (limit < 4) return 0;
  const st = await acquire(env, gid);
  if (!st) return 0; // 処理するものがないか、ほかの呼び出しが処理中
  let used = 0;
  try {
    const locking = st.status === "locking";
    const bits = BigInt(st.bits);
    const cfg = st.announce ? await loadLc(env, gid) : null;
    // 1件あたりの回数(権限 + お知らせ)。最初のチャンネル一覧と、完了時のログの分を残しておく
    const per = st.announce ? 2 : 1;
    let r = null;
    let aborted = 0; // 打ち切ったときのステータス
    const rows = await nextRows(env, gid, locking ? "pending" : "locked", Math.floor((limit - 2) / per));

    if (rows.length) {
      // 今の上書きを見るため、チャンネル一覧を1回だけ取る
      used++;
      r = await dc(env, `/guilds/${gid}/channels`);
      if (r.status === 403 || r.status === 404) {
        // botがサーバーから外された・権限がないなど、やり直しても直らない。毎分のcronで呼び続けないよう、残りを失敗にして打ち切る
        console.error(`lockdown: guild ${gid} のチャンネル一覧を取得できないので打ち切ります (${r.status})`);
        aborted = r.status;
        await abortRows(env, gid, locking ? "pending" : "locked", locking ? "failed" : "stuck");
      } else if (!r.ok) {
        // 一時的なエラー(5xx・429など)は、次のcronでやり直す
        console.error(`lockdown: guild ${gid} のチャンネル一覧を取得できませんでした (${r.status})`);
        return used;
      }
    }

    if (rows.length && !aborted) {
      const byId = new Map((await r.json()).map((c) => [c.id, c]));
      const reason = `/secure panel(ロックダウン): ${locking ? "開始" : "解除"}`;
      const updates = [];
      for (const row of rows) {
        const ch = byId.get(row.channel_id);
        if (!ch) {
          updates.push([row.channel_id, "gone"]);
          continue;
        }
        const ow = ch.permission_overwrites?.find((o) => o.id === gid);
        const allow = BigInt(ow?.allow ?? 0);
        const deny = BigInt(ow?.deny ?? 0);

        let result;
        if (locking) {
          // お知らせは、送信を止める前に投稿する(止めたあとはbotも送れないことがある)
          if (cfg && POSTABLE.has(ch.type)) {
            used++;
            await send(env, ch.id, { content: `${cfg.lockMessage}${st.reason ? `\n理由: ${st.reason}` : ""}`, allowed_mentions: { parse: [] } }).catch(() => null);
          }
          used++;
          result = await writeOverwrite(env, ch.id, gid, allow & ~bits, deny | bits, false, reason);
          updates.push([row.channel_id, result === "ok" ? "locked" : result]);
        } else {
          const prevAllow = BigInt(row.prev_allow);
          const prevDeny = BigInt(row.prev_deny);
          used++;
          result = await writeOverwrite(env, ch.id, gid, (allow & ~bits) | (prevAllow & bits), (deny & ~bits) | (prevDeny & bits), !row.had_ow, reason);
          // 戻せなかったチャンネルは stuck(ロックされたまま。手動で直す必要がある)
          updates.push([row.channel_id, result === "ok" ? "restored" : result === "gone" ? "gone" : "stuck"]);
          if (result === "ok" && cfg && POSTABLE.has(ch.type)) {
            used++;
            await send(env, ch.id, { content: cfg.unlockMessage, allowed_mentions: { parse: [] } }).catch(() => null);
          }
        }
      }
      await markRows(env, gid, updates);
    }

    if (await finishIfDone(env, gid, st.status)) {
      const c = await counts(env, gid);
      used++;
      await secureLog(env, gid, {
        title: locking ? "🚨 ロックダウンが完了しました" : "🔓 ロックダウンの解除が完了しました",
        description: [
          `止めた権限: ${describeBits(bits)}`,
          locking ? `ロックしたチャンネル: ${c.locked ?? 0}件` : `元に戻したチャンネル: ${c.restored ?? 0}件`,
          aborted ? `⚠️ チャンネル一覧を取得できなかったため(${aborted})、途中で打ち切りました。botがサーバーにいるか、「チャンネルを見る」「ロールの管理」権限を確認してください` : "",
          locking && c.failed ? `⚠️ ロックできなかった: ${c.failed}件(botの「ロールの管理」権限と、そのチャンネルでのbotの権限を確認してください)` : "",
          !locking && c.stuck ? `⚠️ 元に戻せなかった: ${c.stuck}件(ロックされたままです。チャンネルの権限を手動で直してください)` : "",
        ]
          .filter(Boolean)
          .join("\n"),
        color: locking ? 0xed4245 : 0x57f287,
      });
    }
  } finally {
    await release(env, gid);
  }
  return used;
}

// cron: 処理が残っているサーバーを進める(緊急なので、bumpより先に budget を使う)
export async function continueAll(env, budget, activeGuilds) {
  for (const gid of await activeGuilds(env)) {
    if (budget.left < 4) break;
    try {
      budget.left -= await step(env, gid, Math.min(budget.left, 30));
    } catch (e) {
      console.error(`lockdown: guild ${gid}: ${e.message}`);
    }
  }
}

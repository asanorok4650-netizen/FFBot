// bump検知・通知のロジック。c はサーバーごとの設定 { channelId, roleId, boards? }
import { IMGS } from "./boards.js";
import { dc, send, textOf, bumperOf, fetchHistory } from "../../lib/discord.js";
import { fmt } from "../../lib/page.js";
import { loadCfg, loadState, patchState, boardsOf } from "./store.js";

const pick = (a) => a[Math.floor(Math.random() * a.length)];

// embedの説明欄に並べるコマンドメンションの個数
const CMD_REPEAT = 30;

// 通知の送信に失敗し続けたとき、予定時刻からこの時間たったら誦めて監視に戻る(毎分再試行する)
const GIVE_UP_MS = 30 * 60_000;

// 感謝メッセージ(bumpした人をメンション表示。通知は飛ばさない)。cronとGateway(realtime.js)で共通
export const thanksBody = (b, userId) => ({
  content: userId
    ? `<@${userId}> さん、${b.name}のBUMPありがとナス！\n空気盛り上がってるか〜？\n(バッチェ盛り上がってますよ〜)`
    : `${b.name} のBUMPありがとナス！`,
  allowed_mentions: { parse: [] },
});

// 見つからなかったときの原因調査用メモ
const diagnose = (b, msgs) => {
  const mine = msgs.filter((m) => m.author.id === b.botId);
  if (!mine.length) {
    return `${b.name}: 直近${msgs.length}件にこのbot(${b.botId})の投稿がありません。チャンネルが違うか、botがこのサーバーにいない可能性があります`;
  }
  const m = mine[0];
  return `${b.name}: 直近${msgs.length}件中このbotの投稿は${mine.length}件あるが、キーワード「${b.keyword}」を含みません。最新(${fmt(Date.parse(m.timestamp))}): ${textOf(m).slice(0, 150)}`;
};

// 過去ログから直近のbumpを探して、通知を予約する(gs はそのサーバーの状態)
export async function backfill(env, c, gs, keys) {
  const lines = [];
  const now = Date.now();
  let dirty = false;

  let msgs;
  try {
    msgs = await fetchHistory(env, c.channelId, 3);
  } catch (e) {
    return { lines: [`取得に失敗しました（${e.message}）。botにチャンネルを見る・メッセージ履歴を読む権限があるか確認してください`], dirty };
  }

  for (const b of boardsOf(c).filter((x) => keys.includes(x.key))) {
    const hit = msgs.find((m) => m.author.id === b.botId && textOf(m).includes(b.keyword));
    if (!hit) {
      lines.push(diagnose(b, msgs));
      continue;
    }
    const t = Date.parse(hit.timestamp);
    const s = (gs[b.key] ??= { phase: "watching", lastSeen: now });
    if (s.phase === "cooldown" && s.bumpedAt >= t) {
      lines.push(`${b.name}: すでに予約済みです`);
      continue;
    }
    Object.assign(s, { phase: "cooldown", bumpedAt: t, lastSeen: Math.max(s.lastSeen ?? 0, t) });
    dirty = true;
    const at = t + b.cooldownMs;
    lines.push(
      at > now
        ? `${b.name}: ${fmt(t)} のbumpを検知。${fmt(at)} に通知を予約しました`
        : `${b.name}: ${fmt(t)} のbumpを検知。通知時刻を過ぎているので、次のcronですぐ通知されます`
    );
  }
  return { lines, dirty };
}

// 1サーバー分の処理。状態が変わったら true
async function tick(env, gid, c, gs, now, budget) {
  const boards = boardsOf(c);
  let dirty = false;

  // 初回は現在時刻を lastSeen にして、過去のbumpを拾わないようにする
  for (const b of boards) {
    if (!gs[b.key]) {
      gs[b.key] = { phase: "watching", lastSeen: now };
      dirty = true;
    }
  }

  // 監視中のボードがあるときだけ、チャンネルのメッセージを1回取得
  let msgs = [];
  if (boards.some((b) => gs[b.key].phase === "watching")) {
    budget.left--;
    try {
      const r = await dc(env, `/channels/${c.channelId}/messages?limit=20`);
      if (r.ok) msgs = await r.json();
      else console.warn(`guild ${gid} channel ${c.channelId}: Discord API ${r.status}`);
    } catch (e) {
      console.error(`guild ${gid} channel ${c.channelId}: ${e.message}`);
    }
  }

  for (const b of boards) {
    const s = gs[b.key];
    try {
      // 待機中: 2時間経ったら通知(本文はロールメンションだけ、コマンドメンションはembedの説明欄)
      if (s.phase === "cooldown") {
        const due = s.bumpedAt + b.cooldownMs;
        if (now >= due) {
          const role = c.roleId;
          const spam = b.cmd ? "\n" + Array(CMD_REPEAT).fill(b.cmd).join(" ") : "";
          budget.left--;
          const r = await send(env, c.channelId, {
            content: role ? `<@&${role}>` : undefined,
            allowed_mentions: role ? { roles: [role] } : { parse: [] },
            embeds: [
              {
                title: `自分、${b.name}のBUMP通知いいっすか？`,
                description:
                  "BUMPしたそうだからBUMP通知ぶち込んでやるぜー\nいきなりメンションしてすみません！許してください！なんでもしますから！\n(なんでもするとは言ってない)" + spam,
                color: 8900346,
                image: { url: pick(IMGS) },
              },
            ],
          });
          if (r.ok) {
            s.phase = "watching";
            dirty = true;
          } else if (now >= due + GIVE_UP_MS) {
            // 権限不足・チャンネル削除などが直らないサーバーで、毎分リクエストを使い続けないようにする
            console.error(`guild ${gid} board ${b.key}: 通知の送信に失敗し続けたので誦めます (Discord API ${r.status})`);
            s.phase = "watching";
            dirty = true;
          } else {
            // cooldown のままにして、次のcronで再試行する(KVには書かない)
            console.warn(`guild ${gid} board ${b.key}: 通知の送信に失敗 (Discord API ${r.status})。次のcronで再試行します`);
          }
        }
        continue;
      }

      // 監視中: bump検知 → 感謝メッセージ(bumpした人をメンション表示。通知は飛ばさない)
      const hit = msgs.find(
        (m) =>
          m.author.id === b.botId &&
          Date.parse(m.timestamp) > s.lastSeen &&
          textOf(m).includes(b.keyword)
      );
      if (hit) {
        const t = Date.parse(hit.timestamp);

        // Gateway(realtime.js)がすでに同じbumpを処理していたら、感謝メッセージを二重に送らない。
        // 手元の state はこの分の開始時点のものなので、送る前に最新を読み直す
        budget.left--;
        const fresh = (await loadState(env))[gid]?.[b.key];
        if (fresh && (fresh.phase === "cooldown" || t <= (fresh.lastSeen ?? 0))) {
          Object.assign(s, fresh); // 保存時に、Gatewayが書いた状態を古いコピーで潰さない
          continue;
        }

        const u = bumperOf(hit);
        budget.left--;
        const r = await send(env, c.channelId, thanksBody(b, u?.id));
        // 感謝メッセージは失敗しても、2時間後の通知のほうが大事なので待機に入る
        if (!r.ok) console.warn(`guild ${gid} board ${b.key}: 感謝メッセージの送信に失敗 (Discord API ${r.status})`);
        Object.assign(s, { phase: "cooldown", bumpedAt: t, lastSeen: t });
        dirty = true;
      }
    } catch (e) {
      console.error(`guild ${gid} board ${b.key}: ${e.message}`);
    }
  }
  return dirty;
}

// cron: 設定済みの全サーバーを順に処理する
// Workers 無料枠はサブリクエスト(fetch+KV)が1回50件までなので、budget で打ち切る。
// 毎分の開始位置をずらして、打ち切られたサーバーも次の分で処理されるようにする(KV書き込みなし)。
export async function runCron(env) {
  const now = Date.now();
  const cfg = await loadCfg(env);
  const st = await loadState(env);
  // 今回の処理で変わったサーバーだけ保存する。値が null なら状態の削除
  const touched = {};

  // 設定が消えたサーバーの状態を掃除
  for (const g of Object.keys(st)) {
    if (!cfg[g]) {
      delete st[g];
      touched[g] = null;
    }
  }

  const ids = Object.keys(cfg);
  const budget = { left: Number(env.SUBREQUEST_BUDGET) || 35 };
  const start = ids.length ? Math.floor(now / 60_000) % ids.length : 0;

  for (let k = 0; k < ids.length && budget.left > 0; k++) {
    const gid = ids[(start + k) % ids.length];
    try {
      const gs = (st[gid] ??= {});
      if (await tick(env, gid, cfg[gid], gs, now, budget)) touched[gid] = gs;
    } catch (e) {
      console.error(`guild ${gid}: ${e.message}`);
    }
  }

  // 変わったサーバー分だけ、最新の state に重ねて保存する(/bump backfill と同時でも互いを潰さない)
  if (Object.keys(touched).length) await patchState(env, touched);
}

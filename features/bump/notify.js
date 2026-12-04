// bump検知・通知のロジック。c はサーバーごとの設定 { channelId, roleId, boards? }
// 状態の読み書きは store.js(D1)。「監視中→待機」(claimBump)も「待機→通知を送信中」(claimNotify)も原子的に取り、取れた側だけが送る
import { IMGS } from "./boards.js";
import { dc, send, textOf, bumperOf, fetchHistory } from "../../lib/discord.js";
import { fmt } from "../../lib/page.js";
import { loadCfg, loadState, ensureRow, claimBump, claimNotify, finishCooldown, scheduleCooldown, deleteGuild, boardsOf } from "./store.js";

const pick = (a) => a[Math.floor(Math.random() * a.length)];

// embedの説明欄に並べるコマンドメンションの個数
const CMD_REPEAT = 30;

// 通知の送信に失敗し続けたとき、予定時刻からこの時間たったら諦めて監視に戻る
const GIVE_UP_MS = 30 * 60_000;

// 通知の送信権(claimNotify)の有効時間。送信に失敗したとき・送信中に落ちたときは、この時間がたつと次のcronが取り直して再試行する
const NOTIFY_LEASE_MS = 2 * 60_000;

// cronでのメッセージ取得(ポーリング)は、Gatewayの取りこぼしを拾うための予備。サーバーごとにずらして、この分おきに1回だけ行う。
// 通知時刻はメッセージの時刻から計算するので、検知が遅れても通知はずれない(感謝メッセージが遅れるだけ)。
// 環境変数 POLL_EVERY_MIN で変えられる(1 にすると毎分に戻る)
const DEFAULT_POLL_EVERY_MIN = 10;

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

// 過去ログから直近のbumpを探して、通知を予約する
export async function backfill(env, gid, c, keys) {
  const lines = [];
  const now = Date.now();

  let msgs;
  try {
    msgs = await fetchHistory(env, c.channelId, 3);
  } catch (e) {
    return { lines: [`取得に失敗しました（${e.message}）。botにチャンネルを見る・メッセージ履歴を読む権限があるか確認してください`] };
  }

  for (const b of boardsOf(c).filter((x) => keys.includes(x.key))) {
    const hit = msgs.find((m) => m.author.id === b.botId && textOf(m).includes(b.keyword));
    if (!hit) {
      lines.push(diagnose(b, msgs));
      continue;
    }
    const t = Date.parse(hit.timestamp);
    // すでに同じかより新しいbumpで予約済みなら false(何も書き換えない)
    if (!(await scheduleCooldown(env, gid, b.key, t))) {
      lines.push(`${b.name}: すでに予約済みです`);
      continue;
    }
    const at = t + b.cooldownMs;
    lines.push(
      at > now
        ? `${b.name}: ${fmt(t)} のbumpを検知。${fmt(at)} に通知を予約しました`
        : `${b.name}: ${fmt(t)} のbumpを検知。通知時刻を過ぎているので、次のcronですぐ通知されます`
    );
  }
  return { lines };
}

// 1サーバー分の処理。gs はそのサーバーの状態(cron開始時点のD1のスナップショット)
// poll が true の分だけ、チャンネルのメッセージを取得してbumpを探す(通知の送信は毎分判定する)
async function tick(env, gid, c, gs, now, budget, poll) {
  const boards = boardsOf(c);

  // 初回は現在時刻を lastSeen にして、過去のbumpを拾わないようにする
  for (const b of boards) {
    if (!gs[b.key]) {
      await ensureRow(env, gid, b.key, now);
      gs[b.key] = { phase: "watching", lastSeen: now };
    }
  }

  // 監視中のボードがあり、このサーバーの取得の番のときだけ、チャンネルのメッセージを1回取得
  let msgs = [];
  if (poll && boards.some((b) => gs[b.key].phase === "watching")) {
    budget.left--;
    try {
      const r = await dc(env, `/channels/${c.channelId}/messages?limit=100`);
      if (r.ok) msgs = await r.json();
      else console.warn(`guild ${gid} channel ${c.channelId}: Discord API ${r.status}`);
    } catch (e) {
      console.error(`guild ${gid} channel ${c.channelId}: ${e.message}`);
    }
  }

  for (const b of boards) {
    const s = gs[b.key];
    try {
      // 待機中(送信中を含む): 2時間経ったら通知(本文はロールメンションだけ、コマンドメンションはembedの説明欄)
      if (s.phase === "cooldown" || s.phase === "notifying") {
        const due = s.bumpedAt + b.cooldownMs;
        if (now >= due) {
          // 送信権を取る。ほかの呼び出しがすでに送った・送信中のときは取れないので、何もしない
          if (!(await claimNotify(env, gid, b.key, s.bumpedAt, now, NOTIFY_LEASE_MS))) continue;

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
            await finishCooldown(env, gid, b.key, s.bumpedAt);
            s.phase = "watching";
          } else if (now >= due + GIVE_UP_MS) {
            // 権限不足・チャンネル削除などが直らないサーバーで、リクエストを使い続けないようにする
            console.error(`guild ${gid} board ${b.key}: 通知の送信に失敗し続けたので諦めます (Discord API ${r.status})`);
            await finishCooldown(env, gid, b.key, s.bumpedAt);
            s.phase = "watching";
          } else {
            // 送信中のまま置いておく(D1には書かない)。送信権の有効時間が切れたら、次のcronが取り直して再試行する
            console.warn(`guild ${gid} board ${b.key}: 通知の送信に失敗 (Discord API ${r.status})。しばらくして再試行します`);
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

        // Gateway(realtime.js)がすでに同じbumpを処理していたら取れないので、感謝メッセージを二重に送らない
        if (!(await claimBump(env, gid, b.key, t))) continue;

        const u = bumperOf(hit);
        budget.left--;
        const r = await send(env, c.channelId, thanksBody(b, u?.id));
        // 感謝メッセージは失敗しても、2時間後の通知のほうが大事なので待機に入る
        if (!r.ok) console.warn(`guild ${gid} board ${b.key}: 感謝メッセージの送信に失敗 (Discord API ${r.status})`);
        Object.assign(s, { phase: "cooldown", bumpedAt: t, lastSeen: t });
      }
    } catch (e) {
      console.error(`guild ${gid} board ${b.key}: ${e.message}`);
    }
  }
}

// サーバーIDから決まる数字(取得の番をずらすのに使う)。同じサーバーは毎回同じ番になる
const slotOf = (gid, n) => [...gid].reduce((a, ch) => a + ch.charCodeAt(0), 0) % n;

// cron: 設定済みの全サーバーを順に処理する
// bumpの検知は主にGateway(Render)が行う。cronのメッセージ取得は予備で、サーバーごとに POLL_EVERY_MIN 分に1回だけ。
// forcePoll が true のときは、全サーバーの取得を今すぐ行う(Gatewayの起動・再接続時の取りこぼし回収。realtime.js から呼ぶ)
// 待機中のサーバーの通知は、毎分判定する(Discord APIを使うのは通知を送るときだけ)。
// Workers 無料枠のサブリクエスト上限(1回50件)に収まるよう、Discord APIの呼び出しは budget で打ち切る。
// 毎分の開始位置をずらして、打ち切られたサーバーも次の分で処理されるようにする。
export async function runCron(env, { forcePoll = false } = {}) {
  const now = Date.now();
  const cfg = await loadCfg(env);
  const st = await loadState(env);

  // 設定が消えたサーバーの状態を掃除
  for (const g of Object.keys(st)) {
    if (!cfg[g]) {
      delete st[g];
      await deleteGuild(env, g).catch((e) => console.error(`guild ${g}: ${e.message}`));
    }
  }

  const ids = Object.keys(cfg);
  const budget = { left: Number(env.SUBREQUEST_BUDGET) || 35 };
  const start = ids.length ? Math.floor(now / 60_000) % ids.length : 0;
  const every = Math.max(1, Math.floor(Number(env.POLL_EVERY_MIN)) || DEFAULT_POLL_EVERY_MIN);
  const minute = Math.floor(now / 60_000);

  for (let k = 0; k < ids.length && budget.left > 0; k++) {
    const gid = ids[(start + k) % ids.length];
    try {
      const gs = (st[gid] ??= {});
      const poll = forcePoll || (minute + slotOf(gid, every)) % every === 0;
      await tick(env, gid, cfg[gid], gs, now, budget, poll);
    } catch (e) {
      console.error(`guild ${gid}: ${e.message}`);
    }
  }
}

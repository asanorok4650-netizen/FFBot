// bump通知Worker: cron毎分1本で複数の掲示板botをまとめて処理する
import { BOARDS, IMGS, chOf } from "./boards.js";
import { dc, send, textOf, bumperOf, fetchHistory } from "./discord.js";
import { renderPage, fmt } from "./page.js";

const pick = (a) => a[Math.floor(Math.random() * a.length)];
const enc = new TextEncoder();

// embedの説明欄に並べるコマンドメンションの個数
const CMD_REPEAT = 30;

const loadState = async (env) => JSON.parse((await env.KV.get("state")) || "{}");

// 合言葉の照合(ADMIN_KEY はシークレットに入れる)
const authed = (env, key) => {
  if (!env.ADMIN_KEY || !key) return false;
  const a = enc.encode(env.ADMIN_KEY);
  const b = enc.encode(String(key));
  return a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b);
};

// 見つからなかったときの原因調査用メモ
const diagnose = (b, msgs) => {
  const mine = msgs.filter((m) => m.author.id === b.botId);
  if (!mine.length) {
    return `${b.name}: 直近${msgs.length}件にこのbot(${b.botId})の投稿がありません。チャンネルかbotIdが違う可能性があります`;
  }
  const m = mine[0];
  return `${b.name}: 直近${msgs.length}件中このbotの投稿は${mine.length}件あるが、キーワード「${b.keyword}」を含みません。最新(${fmt(Date.parse(m.timestamp))}): ${textOf(m).slice(0, 150)}`;
};

// 過去ログから直近のbumpを探して、通知を予約する
async function backfill(env, st, keys) {
  const lines = [];
  const cache = new Map();
  const now = Date.now();
  let dirty = false;

  for (const b of BOARDS.filter((x) => keys.includes(x.key))) {
    try {
      const c = chOf(b, env);
      if (!cache.has(c)) cache.set(c, await fetchHistory(env, c, 3));
      const msgs = cache.get(c);
      const hit = msgs.find((m) => m.author.id === b.botId && textOf(m).includes(b.keyword));
      if (!hit) {
        lines.push(diagnose(b, msgs));
        continue;
      }
      const t = Date.parse(hit.timestamp);
      const s = (st[b.key] ??= { phase: "watching", lastSeen: now });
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
    } catch (e) {
      lines.push(`${b.name}: 取得に失敗しました（${e.message}）`);
    }
  }
  return { lines, dirty };
}

export default {
  async scheduled(_, env) {
    const now = Date.now();
    const st = await loadState(env);
    let dirty = false;

    // 監視中のbotがあるチャンネルだけ、1回ずつメッセージ取得
    const cache = new Map();
    for (const b of BOARDS) {
      const c = chOf(b, env);
      const phase = st[b.key]?.phase ?? "watching";
      if (phase !== "watching" || cache.has(c)) continue;
      const r = await dc(env, `/channels/${c}/messages?limit=20`);
      cache.set(c, r.ok ? await r.json() : []);
    }

    for (const b of BOARDS) {
      const c = chOf(b, env);
      // 初回は現在時刻を lastSeen にして、過去のbumpを拾わないようにする
      if (!st[b.key]) {
        st[b.key] = { phase: "watching", lastSeen: now };
        dirty = true;
      }
      const s = st[b.key];

      // 待機中: 2時間経ったら通知(本文はロールメンションだけ、コマンドメンションはembedの説明欄)
      if (s.phase === "cooldown") {
        if (now >= s.bumpedAt + b.cooldownMs) {
          const role = env.NOTIFY_ROLE_ID;
          const spam = b.cmd ? "\n" + Array(CMD_REPEAT).fill(b.cmd).join(" ") : "";
          await send(env, c, {
            content: role ? `<@&${role}>` : undefined,
            allowed_mentions: role ? { roles: [role] } : { parse: [] },
            embeds: [
              {
                title: `自分、${b.name}のBUMP通知いいっすか？`,
                // TODO: 元コード69行目の末尾が画面で切れていたため、続きを補ってください
                description:
                  "BUMPしたそうだからBUMP通知ぶち込んでやるぜー\nいきなりメンションしてすみません！許してください！なんでもしますから！\n(なんでもするとは言ってない)" + spam,
                color: 8900346,
                image: { url: pick(IMGS) },
              },
            ],
          });
          s.phase = "watching";
          dirty = true;
        }
        continue;
      }

      // 監視中: bump検知 → 感謝メッセージ(bumpした人をメンション表示。通知は飛ばさない)
      const hit = (cache.get(c) || []).find(
        (m) =>
          m.author.id === b.botId &&
          Date.parse(m.timestamp) > s.lastSeen &&
          textOf(m).includes(b.keyword)
      );
      if (hit) {
        const t = Date.parse(hit.timestamp);
        const u = bumperOf(hit);
        await send(env, c, {
          content: u ? `<@${u.id}> さん、${b.name}のBUMPありがとナス！\n空気盛り上がってるか〜？\n(バッチェ盛り上がってますよ〜)` : `${b.name} のBUMPありがとナス！`,
          allowed_mentions: { parse: [] },
        });
        Object.assign(s, { phase: "cooldown", bumpedAt: t, lastSeen: t });
        dirty = true;
      }
    }

    // 状態が変わった時だけKVに書き込む
    if (dirty) await env.KV.put("state", JSON.stringify(st));
  },

  // 次の通知予定ページ + 過去bumpからの予約ボタン
  async fetch(req, env) {
    const url = new URL(req.url);

    if (req.method === "POST" && url.pathname === "/backfill") {
      const form = await req.formData();
      let msg;
      if (!env.ADMIN_KEY) {
        msg = "ADMIN_KEY が未設定です";
      } else if (!authed(env, form.get("key"))) {
        msg = "合言葉が違います";
      } else {
        const board = form.get("board");
        const keys = board === "all" ? BOARDS.map((b) => b.key) : [board];
        const st = await loadState(env);
        const { lines, dirty } = await backfill(env, st, keys);
        if (dirty) await env.KV.put("state", JSON.stringify(st));
        msg = lines.join("\n");
      }
      return Response.redirect(`${url.origin}/?r=${encodeURIComponent(msg)}`, 303);
    }

    const html = renderPage({ st: await loadState(env), now: Date.now(), notice: url.searchParams.get("r") });
    return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
  },
};

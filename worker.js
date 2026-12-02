// bump通知Worker: cron毎分1本で複数の掲示板botをまとめて処理する

const BOARDS = [
  { key: "dissoku", name: "ディス速", botId: "761562078095867916", keyword: "アップしたよ", cooldownMs: 2 * 3600_000 },
  { key: "dcafe", name: "DCafe", botId: "850493201064132659", keyword: "表示順位を上げました", cooldownMs: 2 * 3600_000 },
  { key: "disboard", name: "DISBOARD", botId: "302050872383242240", keyword: "表示順をアップしたよ", cooldownMs: 2 * 3600_000 },
  // 追加はここに足すだけ。別チャンネルなら channelId: "..." を指定
];

// 通知の埋め込みに使う画像(公開されたhttps URL)
const IMGS = [
  "https://cdn.jsdelivr.net/gh/asanorok4650-netizen/images@main/IMG_0824.jpeg",
  "https://cdn.jsdelivr.net/gh/asanorok4650-netizen/images@main/IMG_0878.gif",
  "https://cdn.jsdelivr.net/gh/asanorok4650-netizen/images@main/IMG_0877.gif",
  "https://cdn.jsdelivr.net/gh/asanorok4650-netizen/images@main/20240618_214510.jpeg",
  "https://cdn.jsdelivr.net/gh/asanorok4650-netizen/images@main/IMG_0880.jpeg",
  "https://cdn.jsdelivr.net/gh/asanorok4650-netizen/images@main/IMG_4368.jpeg",
  "https://cdn.jsdelivr.net/gh/asanorok4650-netizen/images@main/20260712_192419.jpeg",
];

const pick = (a) => a[Math.floor(Math.random() * a.length)];

const dc = (env, path, init = {}) =>
  fetch("https://discord.com/api/v10" + path, {
    ...init,
    headers: {
      Authorization: `Bot ${env.DISCORD_TOKEN}`,
      "Content-Type": "application/json",
    },
  });

const send = (env, ch, body) =>
  dc(env, `/channels/${ch}/messages`, { method: "POST", body: JSON.stringify(body) });

// content と embed の title/description をまとめた判定用テキスト
const textOf = (m) =>
  [m.content, ...(m.embeds || []).flatMap((e) => [e.title, e.description])].join("\n");

export default {
  async scheduled(_, env) {
    const now = Date.now();
    const st = JSON.parse((await env.KV.get("state")) || "{}");
    let dirty = false;
    const ch = (b) => b.channelId ?? env.CHANNEL_ID;

    // 監視中のbotがあるチャンネルだけ、1回ずつメッセージ取得
    const cache = new Map();
    for (const b of BOARDS) {
      const phase = st[b.key]?.phase ?? "watching";
      if (phase !== "watching" || cache.has(ch(b))) continue;
      const r = await dc(env, `/channels/${ch(b)}/messages?limit=20`);
      cache.set(ch(b), r.ok ? await r.json() : []);
    }

    for (const b of BOARDS) {
      // 初回は現在時刻を lastSeen にして、過去のbumpを拾わないようにする
      if (!st[b.key]) {
        st[b.key] = { phase: "watching", lastSeen: now };
        dirty = true;
      }
      const s = st[b.key];

      // 待機中: 2時間経ったら通知
      if (s.phase === "cooldown") {
        if (now >= s.bumpedAt + b.cooldownMs) {
          const role = env.NOTIFY_ROLE_ID;
          await send(env, ch(b), {
            content: role ? `<@&${role}>` : undefined,
            allowed_mentions: role ? { roles: [role] } : { parse: [] },
            embeds: [
              {
                title: `自分、${b.name}のBUMP通知いいっすか？`,
                // TODO: 元コード69行目の末尾が画面で切れていたため、続きを補ってください
                description:
                  "BUMPしたそうだからBUMP通知ぶち込んでやるぜー\nいきなりメンションしてすみません！許してください！なんでもしますから！\n(なんでもするとは言ってない)",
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

      // 監視中: bump検知 → 感謝メッセージ
      const hit = (cache.get(ch(b)) || []).find(
        (m) =>
          m.author.id === b.botId &&
          Date.parse(m.timestamp) > s.lastSeen &&
          textOf(m).includes(b.keyword)
      );
      if (hit) {
        const t = Date.parse(hit.timestamp);
        await send(env, ch(b), { content: `${b.name} くん、BUMPありがとナス！` });
        Object.assign(s, { phase: "cooldown", bumpedAt: t, lastSeen: t });
        dirty = true;
      }
    }

    // 状態が変わった時だけKVに書き込む
    if (dirty) await env.KV.put("state", JSON.stringify(st));
  },

  // 次のbump通知予定を表示するページ(KVは読むだけ)
  async fetch(req, env) {
    const st = JSON.parse((await env.KV.get("state")) || "{}");
    const now = Date.now();
    const fmt = (t) =>
      new Date(t).toLocaleString("ja-JP", {
        timeZone: "Asia/Tokyo",
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });

    const rows = BOARDS.map((b) => {
      const s = st[b.key];
      let status;
      if (!s) {
        status = "未初期化（次のcronで開始）";
      } else if (s.phase === "cooldown") {
        const at = s.bumpedAt + b.cooldownMs;
        status =
          at > now
            ? `${fmt(at)} に通知予定（あと${Math.ceil((at - now) / 60000)}分）`
            : "まもなく通知";
      } else {
        status = "bump待ち（次のbumpを検知すると2時間のカウント開始）";
      }
      return `<tr><td>${b.name}</td><td>${status}</td></tr>`;
    }).join("");

    const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>bump-notifier</title>
<style>body{font-family:sans-serif;margin:2rem}td,th{padding:.5rem 1rem;border-bottom:1px solid #ccc;text-align:left}</style>
</head><body><h1>次のbump通知予定</h1>
<table><tr><th>掲示板</th><th>状態</th></tr>${rows}</table>
<p>更新: ${fmt(now)}（JST）</p></body></html>`;

    return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
  },
};

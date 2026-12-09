// 荒らし対策(/secure panel の荒らし対策 = Heat)の、Gateway 側の計算
// 全メッセージを Worker に送ると無料枠(Worker のリクエスト・D1 の書き込み)を使い切るので、Heat はこのプロセスのメモリで計算し、ラインを超えたときだけ送る
// Heat・直近の本文(似た内容の判定用。正規化して300文字まで)・メッセージIDは、メモリにだけ持つ(保存しない。発言がなくなって10分で消す)
//   処罰ラインを超えた → HEAT(処罰と直近の投稿の削除は Worker)。その人の Heat を0に戻し、cooldownMin 分は送らない
//   レポートラインを超えた → 10秒待って同じころに超えた人をまとめ、Heat の高い順に最大10人を HEAT_REPORT で送る(サーバーごとに reportMin 分に1回まで)
//     待つ間にも Heat は減るので、ラインを超えたときの Heat(rep)を覚えておき、待ち始めてから超えた人と、いまも超えている人を載せる
// 再起動(毎日のデプロイなど)で Heat は0に戻る(数分単位の荒らし対策なので、問題にならない)
// スタッフ(オーナー・管理者・「サーバーの管理」を持つ人)はここで外す(Worker でも確かめるが、送るとサーバー情報の取得が無駄になり、レポートにも載ってしまう)
import { scoreMessage, decayed, inviteCodes, RECENT_MAX } from "../features/heat/score.js";

const KEEP_MS = 10 * 60_000; // 発言がなくなってから状態を消すまで
const MSG_MS = 3 * 60_000; // 処罰のときに消す投稿の範囲(直近3分)
const REPORT_WAIT_MS = 10_000;

const roundParts = (parts) => Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, Math.round(v)]).filter(([, v]) => v > 0));

// send(event) → Promise<boolean>: Worker に送る / fetchInvite(code) → Promise<{ guild }>: 招待の取得 / guilds() → { [サーバー]: 判定用の設定 } か null(まだ取れていない)
// isStaff(サーバー, ユーザー, ロール) → スタッフなら true(キャッシュで分からなければ false。Worker が確かめる)
// now / setTimer はテスト用
export function createHeat({ send, fetchInvite, guilds, isStaff = () => false, now = Date.now, setTimer = setTimeout, reportWaitMs = REPORT_WAIT_MS }) {
  const users = new Map(); // "<サーバー>:<ユーザー>" → { heat, parts, at, last, recent, msgs, cool, ch, rep: { at, heat, parts, punished } }
  const reports = new Map(); // サーバー → { timer, next }
  const inviteCache = new Map(); // 招待コード → { guildId, exp }

  // このサーバーの招待コードだけを返す(「このサーバーの招待を許可」のとき。1件につき1時間覚えておく)
  async function ownInvites(guildId, codes) {
    const out = new Set();
    const t = now();
    for (const code of [...new Set(codes)].slice(0, 3)) {
      let hit = inviteCache.get(code);
      if (!hit || hit.exp <= t) {
        try {
          const inv = await fetchInvite(code);
          hit = { guildId: inv?.guild?.id ?? null, exp: t + 60 * 60_000 };
        } catch {
          hit = { guildId: null, exp: t + 10 * 60_000 }; // 無効な招待など
        }
        inviteCache.set(code, hit);
      }
      if (hit.guildId === guildId) out.add(code);
    }
    return out;
  }

  function scheduleReport(guildId) {
    const r = reports.get(guildId) ?? { timer: null, next: 0, start: 0 };
    reports.set(guildId, r);
    if (r.timer || now() < r.next) return;
    r.start = now();
    r.timer = setTimer(async () => {
      r.timer = null;
      const g = guilds()?.[guildId];
      if (!g?.v?.report) return;
      const t = now();
      r.next = t + g.v.reportMin * 60_000;
      const list = [];
      for (const [k, st] of users) {
        if (!k.startsWith(`${guildId}:`)) continue;
        const cur = decayed(st, g.v.decay, t);
        const recent = st.rep && st.rep.at >= r.start;
        if (!recent && cur.heat < g.v.report) continue;
        const peak = recent ? Math.max(st.rep.heat, Math.round(cur.heat)) : Math.round(cur.heat);
        const parts = recent && st.rep.heat >= cur.heat ? st.rep.parts : roundParts(cur.parts);
        list.push({ id: k.slice(guildId.length + 1), heat: Math.round(cur.heat), peak, parts, ch: st.ch, punished: Boolean(recent && st.rep.punished) });
      }
      list.sort((a, b) => b.peak - a.peak);
      if (list.length) await send({ type: "HEAT_REPORT", guild_id: guildId, report: g.v.report, punish: g.v.punish, users: list.slice(0, 10) });
    }, reportWaitMs);
  }

  // MESSAGE_CREATE の d(生のペイロード)
  async function onMessage(d) {
    const all = guilds();
    if (!all) return;
    // 人のふつうの投稿と返信だけ(bot・webhook・システムメッセージは見ない)
    if (!d?.guild_id || !d.author?.id || d.author.bot || d.webhook_id || (d.type !== 0 && d.type !== 19)) return;
    const g = all[d.guild_id];
    if (!g) return;
    const roles = d.member?.roles ?? [];
    if (g.xc?.includes(d.channel_id) || roles.some((r) => g.xr?.includes(r)) || isStaff(d.guild_id, d.author.id, roles)) return;

    const codes = g.oi ? inviteCodes(d.content) : [];
    const own = codes.length ? await ownInvites(d.guild_id, codes) : undefined;

    const t = now();
    const k = `${d.guild_id}:${d.author.id}`;
    const P = g.v;
    const st = users.get(k) ?? { heat: 0, parts: {}, at: t, last: 0, recent: [], msgs: [], cool: 0 };
    const { add, text } = scoreMessage(
      {
        content: d.content,
        mentions: new Set((d.mentions ?? []).map((u) => u.id).filter((id) => id !== d.author.id)).size,
        roleMentions: (d.mention_roles ?? []).length,
        everyone: Boolean(d.mention_everyone),
        attachments: (d.attachments ?? []).length,
        stickers: (d.sticker_items ?? []).length,
      },
      st,
      P,
      t,
      { blacklist: g.bl, ownInvites: own }
    );
    const cur = decayed(st, P.decay, t);
    const before = cur.heat;
    for (const [f, v] of Object.entries(add)) {
      cur.parts[f] = (cur.parts[f] ?? 0) + v;
      cur.heat += v;
    }
    Object.assign(st, cur, { last: t, ch: d.channel_id });
    if (text) {
      st.recent.push({ t: text, at: t });
      if (st.recent.length > RECENT_MAX) st.recent.shift();
    }
    st.msgs = [...st.msgs.filter((x) => t - x.t < MSG_MS), { c: d.channel_id, m: d.id, t }].slice(-50);
    users.set(k, st);

    if (P.report && st.heat >= P.report) {
      const h = Math.round(st.heat);
      if (!st.rep || t - st.rep.at > reportWaitMs || h > st.rep.heat) st.rep = { at: t, heat: h, parts: roundParts(st.parts), punished: false };
      if (before < P.report) scheduleReport(d.guild_id);
    }
    // 処罰ラインを超えた(処罰したあとしばらくは送らない。その間も Heat はたまるので、明けてから超えていれば次の投稿で送る)
    if (st.heat >= P.punish && t >= st.cool) {
      const event = { type: "HEAT", guild_id: d.guild_id, user_id: d.author.id, roles, heat: Math.round(st.heat), parts: roundParts(st.parts), line: P.punish, messages: st.msgs.map(({ c, m }) => ({ c, m })) };
      Object.assign(st, { heat: 0, parts: {}, msgs: [], cool: t + P.cooldownMin * 60_000 });
      if (st.rep) st.rep.punished = true;
      if (!(await send(event))) st.cool = 0; // 送れなかったら、次の投稿でもう一度
    }
  }

  // 発言がなくなって10分たった人(処罰後の待ち時間中の人は残す)と、オフにしたサーバーの人を消す
  function cleanup(t = now()) {
    const all = guilds() ?? {};
    for (const [k, st] of users) if ((t - st.last > KEEP_MS && t >= st.cool) || !all[k.split(":")[0]]) users.delete(k);
    for (const [code, hit] of inviteCache) if (hit.exp <= t) inviteCache.delete(code);
  }

  return { onMessage, cleanup, size: () => users.size };
}

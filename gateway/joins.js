// Join Gate・Anti-Join Raid(/secure panel)の、Gateway 側の判定
// 参加(GUILD_MEMBER_ADD)ごとに、Join Gate の条件の確認と、サーバーごとの参加の Heat の加点を、このプロセスのメモリで行う(保存しない)
//   Join Gate: 条件に当てはまった人を5秒ためて、JOIN_GATE で最大25人ずつ送る(ログ・処罰は Worker)
//   Anti-Join Raid: Heat がラインを超えたら JOIN_RAID(直近の参加者 最大25人)。その後の参加は10秒ごとに JOIN_RAID_MORE でまとめて送る
//     Heat がラインの半分を下回り、送り残しがなくなったら、レイドの見張りを終える(Worker 側の対応は、管理者が選んだ時間で終わる)
//   ふだんとの比較(3σ法。rules.js baseline / spikeOf。オンのサーバーだけ): 1分ごとの参加の数をサーバーごとに6時間ぶん持ち、直近60秒の参加がふだんより飛び抜けて多い間は、参加ごとに追加で加点する
// 再起動(毎日のデプロイなど)で Heat は0に戻る
import { gateFailures, raidPoints, raidValues, decayedHeat, skeleton, createdAt, ageDays, RECENT_MS, RECENT_MAX, BASE_MIN, baseline, spikeOf, ofBase, minJoins } from "../features/joingate/rules.js";

const GATE_WAIT_MS = 5_000;
const MORE_WAIT_MS = 10_000;
const BATCH = 25;
const KEEP_MS = 10 * 60_000;

const roundParts = (parts) => Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, Math.round(v)]).filter(([, v]) => v > 0));

// send(event) → Promise<boolean> / guilds() → { [サーバー]: { g?: Join Gate の設定, r?: { p: 強さ } } } か null(まだ取れていない)
// now / setTimer はテスト用
export function createJoins({ send, guilds, now = Date.now, setTimer = setTimeout, gateWaitMs = GATE_WAIT_MS, moreWaitMs = MORE_WAIT_MS }) {
  const states = new Map(); // サーバー → { heat, parts, at, last, recent, raid: null | { pending, count, timer } }
  const gates = new Map(); // サーバー → { list, timer }
  const hist = new Map(); // サーバー → { since: 見始めた分, counts: Map<分, 人数> }(ふだんの参加。人数だけ)

  // ふだんの参加の記録を返す(なければ作る。いまの分から見始める)
  function histOf(gid, nowMin) {
    let h = hist.get(gid);
    if (!h) hist.set(gid, (h = { since: nowMin, counts: new Map() }));
    return h;
  }

  function queueGate(gid, item) {
    const q = gates.get(gid) ?? { list: [], timer: null };
    gates.set(gid, q);
    q.list.push(item);
    if (q.timer) return;
    q.timer = setTimer(async () => {
      q.timer = null;
      while (q.list.length) {
        const users = q.list.splice(0, BATCH);
        await send({ type: "JOIN_GATE", guild_id: gid, users });
      }
    }, gateWaitMs);
  }

  function scheduleMore(gid, st) {
    if (!st.raid || st.raid.timer) return;
    st.raid.timer = setTimer(async () => {
      const raid = st.raid;
      if (!raid) return;
      raid.timer = null;
      if (raid.pending.length) {
        const users = raid.pending.splice(0);
        await send({ type: "JOIN_RAID_MORE", guild_id: gid, users: users.slice(0, BATCH), count: users.length });
      }
      endIfQuiet(gid, st);
    }, moreWaitMs);
  }

  function endIfQuiet(gid, st) {
    const g = guilds()?.[gid];
    if (!st.raid || st.raid.timer || st.raid.pending.length) return;
    const v = raidValues(g?.r?.p);
    if (!g?.r || decayedHeat(st.heat, st.at, v.decay + (st.extra ?? 0), now()) < v.line / 2) st.raid = null;
  }

  // GUILD_MEMBER_ADD の d(生のペイロード)
  async function onMemberAdd(d) {
    const all = guilds();
    if (!all) return;
    const user = d?.user;
    if (!d?.guild_id || !user?.id || user.bot) return;
    const gid = d.guild_id;
    const g = all[gid];
    if (!g) return;
    const t = now();

    const fails = g.g ? gateFailures(user, d.flags, g.g, t) : [];
    if (fails.length) queueGate(gid, { id: user.id, f: fails, age: ageDays(user.id, t) });

    if (!g.r) return;
    const v = raidValues(g.r.p);
    const st = states.get(gid) ?? { heat: 0, parts: {}, at: t, last: 0, recent: [], times: [], raid: null, extra: 0 };
    states.set(gid, st);
    // ふだんとの比較: 直近60秒の参加の数(この人を含む)と、ふだんの1分あたりの数
    while (st.times.length && t - st.times[0] >= RECENT_MS) st.times.shift();
    st.times.push(t);
    const nowMin = Math.floor(t / 60_000);
    const useBase = g.r.s !== false;
    // ふだんとの比較がオフなら、ふだんの記録は持たない
    const h = useBase ? histOf(gid, nowMin) : null;
    const base = h ? baseline(h.counts, h.since, nowMin) : { ready: false, partial: false, mean: 0, sd: 0 };
    const sp = spikeOf(st.times.length, base, v.sigma);
    // ふだんより多い間は記録しない
    if (h && !sp.spike) h.counts.set(nowMin, (h.counts.get(nowMin) ?? 0) + 1);
    st.base = { mean: base.mean, sd: base.sd, ready: base.ready, cur: st.times.length, z: sp.z };
    // 参加の多いサーバーで、ふだんの参加だけで Heat がたまらないよう、ふだんの分(1分あたり平均 × 基本点)を減る速さに足す
    st.extra = base.partial ? ofBase(base, v) : 0;
    // 見始めた直後(再起動のあと2分)は、ふだんの参加の分を差し引けないので、ためるだけで検知しない。差し引けるようになったら0から数え直す
    const warming = useBase && !base.partial;
    if (useBase && base.partial && !st.warm) {
      st.warm = true;
      st.heat = 0;
      st.parts = {};
    }

    // 減らす(内訳も同じ割合で減らす)
    const dh = decayedHeat(st.heat, st.at, v.decay + st.extra, t);
    const ratio = st.heat > 0 ? dh / st.heat : 0;
    for (const k of Object.keys(st.parts)) st.parts[k] *= ratio;
    st.heat = dh;
    st.at = t;
    endIfQuiet(gid, st);

    const j = { id: user.id, sk: skeleton(user.username), created: createdAt(user.id), gate: fails.length > 0, spike: sp.spike ? sp.z - v.sigma : 0, at: t };
    const add = raidPoints(j, st.recent, v, t);
    for (const [k, x] of Object.entries(add)) {
      st.parts[k] = (st.parts[k] ?? 0) + x;
      st.heat += x;
    }
    st.last = t;
    st.recent = [...st.recent.filter((r) => t - r.at < RECENT_MS), j].slice(-RECENT_MAX);

    if (st.raid) {
      st.raid.pending.push(user.id);
      st.raid.count++;
      scheduleMore(gid, st);
      return;
    }
    if (warming || st.heat < v.line || st.recent.length < minJoins(base)) return;
    // ラインを超えた: 直近1分の参加者を添えて送る
    st.raid = { pending: [], count: st.recent.length, timer: null };
    const users = st.recent.map((r) => r.id).slice(-BATCH);
    const b = st.base;
    const ok = await send({
      type: "JOIN_RAID",
      guild_id: gid,
      heat: Math.round(st.heat),
      line: v.line,
      parts: roundParts(st.parts),
      users,
      count: st.recent.length,
      // ふだんとの比較(記録が足りないときは送らない)。mean・sd は1分あたり、cur は直近60秒の参加の数
      ...(b.ready ? { base: { mean: Math.round(b.mean * 100) / 100, sd: Math.round(b.sd * 100) / 100, cur: b.cur, z: Math.round(b.z * 10) / 10, sigma: v.sigma } } : {}),
    });
    if (!ok) st.raid = null; // 送れなかったら、次の参加でもう一度
  }

  // 参加がなくなって10分たったサーバーと、オフにしたサーバーの状態を消す
  function cleanup(t = now()) {
    const all = guilds() ?? {};
    for (const [gid, st] of states) {
      endIfQuiet(gid, st);
      if ((!st.raid && t - st.last > KEEP_MS) || !all[gid]?.r) states.delete(gid);
    }
    for (const [gid, q] of gates) if (!q.timer && !q.list.length) gates.delete(gid);
    // ふだんの記録: 6時間より古い分を消す。オフにしたサーバーは記録ごと消す
    const nowMin = Math.floor(t / 60_000);
    const old = nowMin - BASE_MIN;
    const useBase = (g) => g?.r && g.r.s !== false;
    for (const [gid, g] of Object.entries(all)) if (useBase(g)) histOf(gid, nowMin); // 参加がなくても、オンにしたときから「0人の分」を数え始める
    for (const [gid, h] of hist) {
      if (!useBase(all[gid])) hist.delete(gid);
      else for (const m of h.counts.keys()) if (m < old) h.counts.delete(m);
    }
  }

  return { onMemberAdd, cleanup, size: () => states.size, raiding: () => [...states.values()].filter((s) => s.raid).length };
}

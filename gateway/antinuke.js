// Anti-Nuke(/secure panel の Anti-Nuke)の、Gateway 側の監視
// 監査ログのイベント(GUILD_AUDIT_LOG_ENTRY_CREATE)を、オンのサーバーについて「操作した人 × 種類」ごとに数える(メモリだけ)
//   しきい値を超えた・すぐ事件にする操作(一括削除)→ NUKE(それまでの操作の一覧と、消されたものの写しを付ける)
//   事件のあと60秒(操作が続けば延長)は、その人のすべての操作を3秒ごとにまとめて NUKE_MORE で送る(巻き戻しに使う)
//   Worker が保存するのは1件の事件で MAX_ACTIONS 件までなので、それを超えた分は送らない(延長だけ続ける)
// 数えないもの: FFBot 自身の操作(隔離・解除も)、信頼するユーザー(設定)、オーナー
//   ただし /channelrole・/permsim のパネルで FFBot が人の代わりに変えた権限の上書きは、その人の操作として数える(rules.js onBehalfOf)
// チャンネルの権限の変更(ow)は、件数ではなく変えられたチャンネルの数で数える(rules.js countOf)
// 隔離中の人へのロールの付与などの「隔離の解除」は、件数に関係なくすぐ NUKE にする(種類 unq)
// 消されたチャンネル・ロールの中身は、削除イベントの時点で写しを取り(remember)、監査ログの件と target_id で結びつける
// ふつうの管理操作では Worker に何も送らない(無料枠を使わない)。再起動で数えた件数は0に戻る
import { kindsOf, slim, countOf, onBehalfOf, DEFAULT_WINDOW, UNQ, MAX_ACTIONS } from "../features/antinuke/rules.js";

const SNAP_MS = 60_000; // 写しを持っておく時間(監査ログの件はふつう数秒以内に届く)
const INCIDENT_MS = 60_000; // 事件のあと、続きの操作を送る時間(操作のたびに延長)
const FLUSH_MS = 3_000;

// send(event) → Promise<boolean> / guilds() → { [サーバー]: { t: 信頼するユーザー, k: { 種類: 件数 }, w: 秒 } } か null
// ownerOf(サーバー) → オーナーのID / rolePerms(サーバー, ロール) → 権限(文字列)か null / selfId() → FFBot のID / botRoleOf(サーバー) → FFBot のロールのID
// サーバーの設定の q: 隔離中の人、qr: 隔離ロール(隔離を勝手に解く操作は、件数に関係なくすぐ事件にする)
export function createAntinuke({ send, guilds, ownerOf = () => null, rolePerms = () => null, selfId = () => null, botRoleOf = () => null, now = Date.now, setTimer = setTimeout }) {
  const snaps = new Map(); // "<サーバー>:<対象>" → { snap, exp }
  const users = new Map(); // "<サーバー>:<人>" → { acts: [操作], incident: { key, until, buf, timer, sent(送った・送る予定の操作の数) } | null }

  // 消される直前の中身を覚えておく(削除イベントの時点で呼ぶ)
  function remember(gid, id, snap) {
    if (!gid || !id || !snap || !guilds()?.[gid]) return;
    snaps.set(`${gid}:${id}`, { snap, exp: now() + SNAP_MS });
  }

  function flush(gid, uid, st) {
    const inc = st.incident;
    if (!inc) return;
    inc.timer = null;
    const actions = inc.buf.splice(0);
    if (actions.length) send({ type: "NUKE_MORE", key: inc.key, guild_id: gid, executor: uid, actions });
  }

  async function onAudit(e) {
    const gid = e?.guild_id;
    const g = guilds()?.[gid];
    let uid = e?.user_id;
    if (!g || !uid) return;
    // FFBot 自身の操作は数えない。人の代わりに行った権限の変更だけ、その人の操作にする
    if (uid === selfId() && !(uid = onBehalfOf(e))) return;
    if ((g.t ?? []).includes(uid) || ownerOf(gid) === uid) return;
    const t = now();
    const k = `${gid}:${uid}`;
    const st = users.get(k) ?? { acts: [], incident: null };
    const kinds = kindsOf(e, (rid) => rolePerms(gid, rid), { users: g.q ?? [], role: g.qr ?? null, botRole: botRoleOf(gid) }).filter((x) => x.kind === UNQ || (g.k?.[x.kind] ?? 0) > 0);
    const active = st.incident && t < st.incident.until;
    // 事件中でなければ、監視する種類だけ。事件中は巻き戻しのため、その人のすべての操作を送る
    if (!kinds.length && !active) return;
    const a = { ...slim(e), kinds: kinds.map((x) => x.kind), at: t, snap: snaps.get(`${gid}:${e.target_id}`)?.snap ?? null };
    users.set(k, st);

    if (active) {
      st.incident.until = t + INCIDENT_MS;
      // 上限を超えた分は Worker が保存しないので送らない(隔離の解除は、対処のために送る)
      if (st.incident.sent >= MAX_ACTIONS && !a.kinds.includes(UNQ)) return;
      st.incident.sent++;
      st.incident.buf.push(a);
      if (!st.incident.timer) st.incident.timer = setTimer(() => flush(gid, uid, st), FLUSH_MS);
      return;
    }
    const windowMs = (g.w ?? DEFAULT_WINDOW) * 1000;
    st.acts = [...st.acts.filter((x) => t - x.at < windowMs), a];
    const count = (kind) => countOf(st.acts, kind);
    const hit = kinds.find((x) => x.instant || count(x.kind) >= g.k[x.kind]);
    if (!hit) return;
    const n = count(hit.kind);
    const actions = st.acts;
    const incident = { key: `${gid}-${uid}-${t}`, until: t + INCIDENT_MS, buf: [], timer: null, sent: actions.length };
    st.incident = incident;
    st.acts = [];
    const ok = await send({ type: "NUKE", key: incident.key, guild_id: gid, executor: uid, kind: hit.kind, count: n, actions });
    if (!ok && st.incident === incident) {
      // 送れなかったら、次の操作でもう一度事件にできるようにする
      st.incident = null;
      st.acts = actions;
    }
  }

  // 古い写し・操作のない人を消す
  function cleanup(t = now()) {
    for (const [k, s] of snaps) if (s.exp <= t) snaps.delete(k);
    const all = guilds() ?? {};
    for (const [k, st] of users) {
      const g = all[k.split(":")[0]];
      const windowMs = (g?.w ?? DEFAULT_WINDOW) * 1000;
      st.acts = st.acts.filter((x) => t - x.at < windowMs);
      if (st.incident && t >= st.incident.until && !st.incident.timer) st.incident = null;
      if (!g || (!st.acts.length && !st.incident)) users.delete(k);
    }
  }

  return { onAudit, remember, cleanup, size: () => users.size };
}

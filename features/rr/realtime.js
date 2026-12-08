// リアクション → ロールの付与・削除。Gateway(Render)から転送された REACTION_ADD / REACTION_REMOVE を受けて、Discord REST APIでロールを変える
// ロールは1つずつ PUT / DELETE する(ロール一覧をまるごと置き換えると、同時に起きた他の変更を消してしまうため)
// 同じ人のリアクションは rr_lock(D1)で1件ずつ処理するので、素早く連続で押しても排他グループが崩れない
import { dc } from "../../lib/discord.js";
import { getBinding, groupsOf, acquireLock, releaseLock } from "./store.js";
import { emojiKeyOf } from "./emoji.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ロールを1つ付ける(PUT)/外す(DELETE)。レート制限(429)のときは待って数回やり直す
async function setRole(env, gid, uid, rid, method) {
  for (let n = 0; n < 3; n++) {
    const r = await dc(env, `/guilds/${gid}/members/${uid}/roles/${rid}`, { method });
    if (r.status !== 429) {
      if (!r.ok) console.error(`rr: ロール${method === "PUT" ? "付与" : "削除"}に失敗 ${r.status} (guild ${gid} role ${rid})。botの「ロールの管理」権限と、botのロールの位置を確認してください`);
      return r.ok;
    }
    const wait = (await r.json().catch(() => ({}))).retry_after ?? 1;
    await sleep(Math.min(wait, 5) * 1000);
  }
  return false;
}

// リアクションを付けたときの、付与するロールと外すロールを決める
//   ・割り当ての「外すロール」
//   ・付与するロールと同じグループの、他のロール(排他: 最後に取ったものだけが残る)
// 付与するロールは外さない。同じグループのロールを複数同時に付与する割り当ては、最後の1つだけ付与する
export function planAdd(b, groups) {
  const lastOfGroup = new Map();
  for (const r of b.add) if (groups.has(r)) lastOfGroup.set(groups.get(r), r);
  const add = b.add.filter((r) => !groups.has(r) || lastOfGroup.get(groups.get(r)) === r);

  const remove = new Set(b.remove);
  const taken = new Set(add.filter((r) => groups.has(r)).map((r) => groups.get(r)));
  for (const [role, g] of groups) if (taken.has(g)) remove.add(role);
  for (const r of add) remove.delete(r);
  return { add, remove: [...remove] };
}

export async function handleGatewayEvent(event, env) {
  if (event.type !== "REACTION_ADD" && event.type !== "REACTION_REMOVE") return;
  if (!event.guild_id || !event.user_id || event.user_id === env.DISCORD_APP_ID) return;

  const b = await getBinding(env, event.message_id, emojiKeyOf(event.emoji));
  if (!b) return;

  const gid = event.guild_id;
  const uid = event.user_id;
  const lockKey = `${gid}:${uid}`;
  const locked = await acquireLock(env, lockKey);
  if (!locked) console.warn(`rr: ${lockKey} の順番待ちがタイムアウトしたので、そのまま処理します`);
  try {
    // 付けたとき: 付与+削除(+排他)。外したとき: その割り当てで付与したロールだけ外す(「外すロール」は戻さない)
    const plan = event.type === "REACTION_ADD" ? planAdd(b, await groupsOf(env, gid)) : { add: [], remove: b.add };
    const ops = plan.add.length + plan.remove.length;
    if (!ops) return;

    // 変えるロールが1つだけなら、メンバーを取得せずにそのまま送る(付与・削除は、すでにその状態でも害がないので、取得の1回を省ける)。
    // 2つ以上なら、持っているロールを取得して、要るものだけ送る(排他グループで、関係ないロールの削除を何回も送らないため)
    // botのリアクションは、Gateway が転送前に除いている(付けたとき)
    if (ops === 1) {
      const [rid] = plan.add.length ? plan.add : plan.remove;
      await setRole(env, gid, uid, rid, plan.add.length ? "PUT" : "DELETE");
      return;
    }
    const res = await dc(env, `/guilds/${gid}/members/${uid}`);
    if (!res.ok) return console.error(`rr: メンバー取得に失敗 ${res.status} (guild ${gid} user ${uid})`);
    const member = await res.json();
    if (member.user?.bot) return;
    const has = new Set(member.roles);

    await Promise.all([
      ...plan.remove.filter((r) => has.has(r)).map((r) => setRole(env, gid, uid, r, "DELETE")),
      ...plan.add.filter((r) => !has.has(r)).map((r) => setRole(env, gid, uid, r, "PUT")),
    ]);
  } finally {
    if (locked) await releaseLock(env, lockKey).catch(() => {});
  }
}

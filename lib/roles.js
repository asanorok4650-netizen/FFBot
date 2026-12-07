// ロールの付与・削除まわりの共通処理(rr・verify など)
import { dc } from "./discord.js";

// 指定したロールを付与・削除できるか調べる。errors は設定できない理由、warns は設定はできるが動かない理由
export async function roleProblems(env, gid, ids) {
  if (!ids.length) return { errors: [], warns: [] };
  const [rr, mr] = await Promise.all([dc(env, `/guilds/${gid}/roles`), dc(env, `/guilds/${gid}/members/${env.DISCORD_APP_ID}`)]);
  if (!rr.ok || !mr.ok) return { errors: [], warns: ["⚠️ ロールの位置を確認できませんでした。botの「ロールの管理」権限と、botのロールの位置を確認してください。"] };
  const roles = new Map((await rr.json()).map((r) => [r.id, r]));
  const me = await mr.json();
  const top = Math.max(0, ...me.roles.map((id) => roles.get(id)?.position ?? 0));
  const errors = [];
  const warns = [];
  for (const id of ids) {
    const r = roles.get(id);
    if (!r) errors.push(`<@&${id}> が見つかりません。`);
    else if (id === gid) errors.push("@everyone は指定できません。");
    else if (r.managed) errors.push(`<@&${id}> はbotや連携サービスが管理するロールなので、付与・削除できません。`);
    else if (r.position >= top) warns.push(`⚠️ <@&${id}> はbotのロールと同じか上にあるため、付与・削除できません。サーバー設定 → ロール で、botのロールを上に移動してください。`);
  }
  return { errors, warns };
}

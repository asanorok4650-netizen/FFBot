// Botグループの編集パネル(管理者のみ)。/secure panel(features/secure)の一覧のメニューから開く
//
// パネルの部品:
//   1. Botロール(全botに付ける共通のロール)
//   2. [🤖 自動付与: オン/オフ] [🔄 今すぐ付与] [🧹 権限をなしにする] [← 一覧に戻る]
// Botロールは見た目・まとまり用(メンバー一覧で別枠に表示する)。全botに付くので、権限はなしを推奨する
// (botの権限は、招待したときに作られる各botの管理ロールで足りる)
import { dc, editOriginal } from "../../lib/discord.js";
import { json, reply, isAdmin } from "../../lib/interactions.js";
import { noteEmbed } from "../../lib/ui.js";
import { direct } from "../../lib/memo.js";
import { pokeGateway } from "../../lib/gateway.js";
import { secureLog } from "../secure/store.js";
import { loadBg, saveBg, autoActive, ROLE_BODY } from "./config.js";
import { detect, roleIssue, sync } from "./core.js";

const NO_PERM = "この操作には「管理者」権限が必要です。";
const MAX_SHOWN = 30;
const REALTIME_NOTE =
  "新しいbotへの付与は、Gateway(Render)が動いていればすぐ、止まっていても1時間以内に行います。権限なしで招待されたbotは、Gateway の `ENABLE_GUILD_MEMBERS=1`(Server Members Intent)がないと見つけられません。";

// /secure panel の一覧に出す1行
export async function botgroupSummary(env, gid, once = direct) {
  const cfg = await once(loadBg, env, gid);
  if (!cfg.roleId) return { ready: false, text: "⬜ 未導入(Botロールが未設定)" };
  return { ready: true, text: `✅ 導入済み — <@&${cfg.roleId}> / 自動付与 ${cfg.auto ? "オン" : "オフ"} / 付与済み ${cfg.known.length}体` };
}

// 権限の名前は数が多いので、ビットの数だけ数える
const countBits = (p) => [...BigInt(p).toString(2)].filter((c) => c === "1").length;

// ---------- パネルの見た目 ----------
export async function botgroupPanel(env, gid, note = "") {
  const cfg = await loadBg(env, gid);
  const d = await detect(env, gid, cfg.roleId);
  const role = cfg.roleId && !d.error ? d.roles.get(cfg.roleId) : null;
  const perms = role ? BigInt(role.permissions) : 0n;

  const lines = [
    `**Botロール:** ${cfg.roleId ? `<@&${cfg.roleId}>` : "未設定(下のメニューで選ぶか、/secure panel のおまかせ導入で作れます)"}`,
    `**自動付与:** ${cfg.auto ? "オン(新しく入ったbotに付ける)" : "オフ(「🔄 今すぐ付与」のときだけ付ける)"}`,
  ];
  if (role) lines.push(`**ロールの権限:** ${perms ? `⚠️ ${countBits(perms)}個あります。全botに付くので、なし(見た目だけ)をおすすめします` : "なし(見た目だけ) ✅"}`);
  const issue = cfg.roleId && !d.error ? roleIssue(d, cfg.roleId, gid) : "";
  if (issue) lines.push(issue);

  if (d.error) lines.push("", `⚠️ botの一覧を取得できませんでした(${d.error})`);
  else {
    const ids = [...d.bots.keys()];
    const mark = (id) => (d.bots.get(id) === true || (d.bots.get(id) === null && cfg.known.includes(id)) ? "✅" : d.bots.get(id) === false ? "⬜" : "❔");
    lines.push("", `**見つかったbot(${ids.length}体):** ✅ 付与済み ⬜ 未付与 ❔ 未確認`);
    lines.push(ids.length ? ids.slice(0, MAX_SHOWN).map((id) => `${mark(id)} <@${id}>`).join(" ") + (ids.length > MAX_SHOWN ? ` ほか${ids.length - MAX_SHOWN}体` : "") : "なし");
    if (!d.membersOk) lines.push("※ メンバー一覧を取得できない(Server Members Intent が無効)ため、招待時に作られる管理ロールからbotを探しています。");
  }
  lines.push("", `※ ${REALTIME_NOTE}`);

  const button = (custom_id, text, style = 2, disabled = false) => ({ type: 2, style, custom_id, label: text, disabled });
  return {
    embeds: [{ title: `🤖 Botグループ ${cfg.roleId ? "✅" : "⬜"}`, description: lines.join("\n").slice(0, 4000), color: ROLE_BODY.color }, ...noteEmbed(note)],
    components: [
      {
        type: 1,
        components: [
          {
            type: 6,
            custom_id: "botgroup_p:role",
            placeholder: "🤖 全botに付けるBotロール",
            min_values: 0,
            max_values: 1,
            ...(cfg.roleId ? { default_values: [{ id: cfg.roleId, type: "role" }] } : {}),
          },
        ],
      },
      {
        type: 1,
        components: [
          button("botgroup_p:auto", `🤖 自動付与: ${cfg.auto ? "オン" : "オフ"}`, cfg.auto ? 1 : 2),
          button("botgroup_p:sync", "🔄 今すぐ付与", 2, !cfg.roleId),
          button("botgroup_p:noperm", "🧹 権限をなしにする", 2, !perms),
          button("sc:home", "← 一覧に戻る"),
        ],
      },
    ],
    allowed_mentions: { parse: [] },
  };
}

// 付与の結果の文
function syncNote(res) {
  if (res.error) return res.error;
  const parts = [];
  if (res.added.length) parts.push(`✅ ${res.added.length}体に付けました: ${res.added.map((id) => `<@${id}>`).join(" ")}`);
  if (res.failed.length) parts.push(`⚠️ 付けられなかったbot: ${res.failed.map((f) => `<@${f.id}>(${f.status})`).join(" ")}。botの「ロールの管理」権限と、Botロールの位置を確認してください。`);
  if (res.rest.length) parts.push(`残り${res.rest.length}体は、もう一度押すか、次の自動付与(1時間以内)で付けます。`);
  return parts.join("\n") || "付ける必要のあるbotはありませんでした。";
}

// 付けて、覚えたbotを保存する(押した人の名前を監査ログに残す)
async function runSync(env, gid, cfg, who, force) {
  const res = await sync(env, gid, cfg, { force, limit: 25, reason: `/secure panel(Botグループ): 付与 (${who})` });
  if (!res.error) await saveBg(env, gid, { ...(await loadBg(env, gid)), known: res.known });
  if (res.added?.length) {
    await secureLog(env, gid, { title: "🤖 Botロールを付与", description: `<@&${cfg.roleId}> を付けました: ${res.added.map((id) => `<@${id}>`).join(" ")}(${who})`, color: ROLE_BODY.color });
  }
  return syncNote(res);
}

// ---------- おまかせ導入(/secure panel から) ----------
// 権限なしの「Bot」ロールを作って、見つかったbotに付ける
export async function setupBotgroup(i, env) {
  const gid = i.guild_id;
  const who = i.member.user.username;
  const r = await dc(env, `/guilds/${gid}/roles`, {
    method: "POST",
    headers: { "X-Audit-Log-Reason": encodeURIComponent(`/secure panel(Botグループ): 導入 (${who})`) },
    body: JSON.stringify(ROLE_BODY),
  });
  if (!r.ok) throw new Error(`ロールを作れませんでした(${r.status})。botに「ロールの管理」権限があるか確認してください`);
  const roleId = (await r.json()).id;
  const cfg = { ...(await loadBg(env, gid)), roleId, auto: true, known: [] };
  if (await saveBg(env, gid, cfg)) await pokeGateway(env);
  return [`✅ 権限なしのロール <@&${roleId}> を作りました(メンバー一覧で別枠に表示されます)。`, await runSync(env, gid, cfg, who, true)].join("\n");
}

// ---------- 操作 ----------
const update = async (env, gid, note) => json({ type: 7, data: await botgroupPanel(env, gid, note) });

export async function handlePanel(i, env, ctx) {
  if (!isAdmin(i)) return reply(NO_PERM);
  const gid = i.guild_id;
  const id = i.data.custom_id;
  const who = i.member.user.username;
  const cfg = await loadBg(env, gid);
  // 時間がかかる操作は、先に「変更なし」で応答して、あとからパネルを書き換える
  const later = (work) => {
    ctx.waitUntil(
      (async () => {
        let note;
        try {
          note = await work();
        } catch (e) {
          console.error(e);
          note = `⚠️ 失敗しました(${e.message})`;
        }
        await editOriginal(i, await botgroupPanel(env, gid, note));
      })()
    );
    return json({ type: 6 });
  };

  switch (id) {
    case "botgroup_p:role": {
      const roleId = i.data.values?.[0] ?? null;
      if (roleId === cfg.roleId) return update(env, gid);
      // ロールを変えたら、新しいロールを付け直す(前のロールは外さない)
      const next = { ...cfg, roleId, known: [] };
      if (await saveBg(env, gid, next)) ctx.waitUntil(pokeGateway(env));
      if (!roleId) return update(env, gid, "Botロールを外しました(すでに付けたロールはそのまま残ります)。");
      return later(async () => [`Botロールを <@&${roleId}> にしました。`, cfg.roleId ? `前のロール <@&${cfg.roleId}> は外していません。` : "", next.auto ? await runSync(env, gid, next, who, true) : "「🔄 今すぐ付与」で見つかったbotに付けられます。"].filter(Boolean).join("\n"));
    }
    case "botgroup_p:auto": {
      const next = { ...cfg, auto: !cfg.auto };
      if (await saveBg(env, gid, next)) ctx.waitUntil(pokeGateway(env));
      if (!autoActive(next)) return update(env, gid, next.auto ? "⚠️ Botロールを選ぶと、自動付与が始まります。" : "自動付与をオフにしました。");
      // オンにしたときは、いまいるbotにも付ける
      return later(async () => ["自動付与をオンにしました。", await runSync(env, gid, next, who, false)].join("\n"));
    }
    case "botgroup_p:sync":
      if (!cfg.roleId) return update(env, gid, "⚠️ 先にBotロールを選んでください。");
      // 手動で外したbotにも付け直す
      return later(() => runSync(env, gid, cfg, who, true));
    case "botgroup_p:noperm": {
      if (!cfg.roleId) return update(env, gid);
      const r = await dc(env, `/guilds/${gid}/roles/${cfg.roleId}`, {
        method: "PATCH",
        headers: { "X-Audit-Log-Reason": encodeURIComponent(`/secure panel(Botグループ): Botロールを権限なしに (${who})`) },
        body: JSON.stringify({ permissions: "0" }),
      });
      return update(env, gid, r.ok ? `✅ <@&${cfg.roleId}> の権限をすべて外しました(見た目だけのロールになりました)。` : `⚠️ 権限を変えられませんでした(${r.status})。botの「ロールの管理」権限と、Botロールがbotのロールより下にあるか確認してください。`);
    }
    default:
      return reply("未対応の操作です。");
  }
}

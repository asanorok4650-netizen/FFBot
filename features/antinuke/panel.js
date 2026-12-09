// Anti-Nuke の編集パネル。/secure panel(features/secure)の一覧のメニューから開く
// 管理者も監視の対象なので、このパネルを操作できるのは **オーナーと信頼するユーザーだけ**(ほかのモジュールと違う)。信頼するユーザーを変えられるのはオーナーだけ
//   1. 信頼するユーザー・bot(最大10。数えない)  2. 監視する操作  3. ログチャンネル
//   4. [オン/オフ] [件数 (1)] [件数 (2)・時間] [オーナーへの DM] [← 一覧に戻る]
// 件数はモーダルで入れる(1つ5項目まで。2つの数値を持つ項目は「1/1」のように1欄に書く)
// Discord API はパネルを開くたびに2回(サーバー情報 = オーナーとロール / bot のメンバー情報)
import { json, reply } from "../../lib/interactions.js";
import { label, textInput, modalValues, noteEmbed } from "../../lib/ui.js";
import { direct } from "../../lib/memo.js";
import { dc } from "../../lib/discord.js";
import { pokeGateway } from "../../lib/gateway.js";
import { loadAn, saveAn, countsOf, MAX_TRUSTED, WINDOW_RANGE, COUNT_RANGE } from "./config.js";
import { KINDS } from "./rules.js";

const NO_PERM = "Anti-Nuke の設定は、サーバーのオーナーと「信頼するユーザー」だけが変更できます(乗っ取られた管理者アカウントにオフにされないようにするため)。";
const NOTE =
  "Gateway(Render)が監査ログを受け取っている間だけ働きます。bot に「**監査ログを表示**」権限が必要です。オーナーと信頼するユーザー・FFBot 自身の操作は数えません(管理者・ほかの bot は数えます)。";

const FORMS = {
  1: { title: "件数 (1)", fields: [["chDel"], ["chNew"], ["roleDel"], ["roleNew"], ["ban"]] },
  2: { title: "件数 (2)・時間", fields: [["kick"], ["webhook"], ["danger"], ["botAdd", "guild"], ["window"]] },
};
const fieldLabel = (keys) => (keys[0] === "window" ? `数える時間(秒。${WINDOW_RANGE[0]}〜${WINDOW_RANGE[1]})` : keys.map((k) => KINDS[k].label).join(" / "));

const button = (custom_id, text, style = 2) => ({ type: 2, style, custom_id, label: text });

// サーバー情報(オーナー・ロール)と bot のロールの一番上の位置
async function loadGuild(env, gid) {
  const [g, me] = await Promise.all([dc(env, `/guilds/${gid}`), dc(env, `/guilds/${gid}/members/${env.DISCORD_APP_ID}`)]);
  if (!g.ok) return { error: g.status };
  const guild = await g.json();
  const member = me.ok ? await me.json() : { roles: [] };
  const pos = new Map(guild.roles.map((r) => [r.id, r.position]));
  const top = Math.max(0, ...member.roles.map((id) => pos.get(id) ?? 0));
  return { guild, top, mine: member.roles };
}

// オーナーか信頼するユーザーか
export const canEdit = (cfg, ownerId, uid) => !!uid && (uid === ownerId || cfg.trusted.includes(uid));

// /secure panel の一覧に出す1行
export async function antinukeSummary(env, gid, once = direct) {
  const cfg = await once(loadAn, env, gid);
  if (!cfg.enabled) return { ready: false, text: "⬜ オフ" };
  const on = Object.values(countsOf(cfg)).filter((n) => n > 0).length;
  return { ready: true, text: `✅ オン — 監視 ${on}種類 / ${cfg.window}秒 / 信頼するユーザー ${cfg.trusted.length}人` };
}

export async function antinukePanel(env, gid, note = "", { user, g } = {}) {
  const [cfg, gl] = await Promise.all([loadAn(env, gid), g ?? loadGuild(env, gid)]);
  if (gl.error) return { content: `⚠️ サーバー情報を取得できませんでした(${gl.error})。`, embeds: [], components: [{ type: 1, components: [button("sc:home", "← 一覧に戻る")] }] };
  const owner = gl.guild.owner_id;

  if (!canEdit(cfg, owner, user)) {
    return {
      content: "",
      embeds: [{ title: `🛡️ Anti-Nuke ${cfg.enabled ? "✅" : "⬜"}`, description: `**状態:** ${cfg.enabled ? "オン" : "オフ"}\n\n${NO_PERM}`, color: 0x2b2d31 }, ...noteEmbed(note)],
      components: [{ type: 1, components: [button("sc:home", "← 一覧に戻る")] }],
      allowed_mentions: { parse: [] },
    };
  }

  const counts = countsOf(cfg);
  const above = gl.guild.roles
    .filter((r) => r.position > gl.top && !gl.mine.includes(r.id))
    .sort((a, b) => b.position - a.position)
    .map((r) => `<@&${r.id}>`);
  const lines = [
    `**状態:** ${cfg.enabled ? "オン" : "オフ"}`,
    `**信頼するユーザー:** ${cfg.trusted.length ? cfg.trusted.map((id) => `<@${id}>`).join(" ") : "なし"}(オーナー <@${owner}> は常に信頼。変えられるのはオーナーだけ)`,
    `**監視する操作(同じ人が ${cfg.window}秒以内に):**`,
    ...Object.entries(KINDS).map(([k, d]) => `${counts[k] ? "✅" : "⬜"} ${d.label}${counts[k] ? `: ${counts[k]}件` : ""}`),
    `**ログ:** ${cfg.logChannelId ? `<#${cfg.logChannelId}>` : "セキュリティログ"} / **オーナーへの DM:** ${cfg.ownerDm ? "送る" : "送らない"}`,
    "",
    above.length
      ? `⚠️ bot より上のロール: ${above.slice(0, 15).join(" ")}${above.length > 15 ? ` ほか${above.length - 15}個` : ""}\nこれらのロールを持つ人の操作は記録できますが、今後の隔離などの対処ができません。サーバー設定で bot のロールをできるだけ上に移動してください。`
      : "✅ bot のロールは一番上にあります。",
    "",
    `※ ${NOTE}`,
  ];
  return {
    content: "",
    embeds: [{ title: `🛡️ Anti-Nuke ${cfg.enabled ? "✅" : "⬜"}`, description: lines.join("\n").slice(0, 4000), color: 0xed4245 }, ...noteEmbed(note)],
    components: [
      {
        type: 1,
        components: [
          {
            type: 5,
            custom_id: "an_p:trust",
            placeholder: "🤝 信頼するユーザー・bot(オーナーだけ変更できます)",
            min_values: 0,
            max_values: MAX_TRUSTED,
            ...(cfg.trusted.length ? { default_values: cfg.trusted.map((id) => ({ id, type: "user" })) } : {}),
          },
        ],
      },
      {
        type: 1,
        components: [
          {
            type: 3,
            custom_id: "an_p:kinds",
            placeholder: "監視する操作",
            min_values: 0,
            max_values: Object.keys(KINDS).length,
            options: Object.entries(KINDS).map(([value, d]) => ({ label: d.label, value, default: counts[value] > 0 })),
          },
        ],
      },
      {
        type: 1,
        components: [
          {
            type: 8,
            custom_id: "an_p:log",
            placeholder: "📝 ログチャンネル(未設定ならセキュリティログ)",
            min_values: 0,
            max_values: 1,
            channel_types: [0, 5],
            ...(cfg.logChannelId ? { default_values: [{ id: cfg.logChannelId, type: "channel" }] } : {}),
          },
        ],
      },
      {
        type: 1,
        components: [
          button("an_p:on", cfg.enabled ? "🛡️ オン" : "⬜ オフ", cfg.enabled ? 3 : 2),
          button("an_p:m1", "件数 (1)"),
          button("an_p:m2", "件数 (2)・時間"),
          button("an_p:dm", `📨 オーナーへの DM: ${cfg.ownerDm ? "送る" : "送らない"}`, cfg.ownerDm ? 1 : 2),
          button("sc:home", "← 一覧に戻る"),
        ],
      },
    ],
    allowed_mentions: { parse: [] },
  };
}

function modal(n, cfg) {
  const f = FORMS[n];
  const counts = { ...Object.fromEntries(Object.entries(KINDS).map(([k, d]) => [k, cfg.counts[k] ?? d.count])), window: cfg.window };
  return {
    type: 9,
    data: {
      custom_id: `an_m:${n}`,
      title: f.title,
      components: f.fields.map((keys) => label(fieldLabel(keys).slice(0, 45), textInput(keys.join("_"), { value: keys.map((k) => counts[k]).join("/"), max: 20 }))),
    },
  };
}

// モーダルの値 → { 値 } か { error }
function parseForm(n, i) {
  const m = modalValues(i);
  const out = {};
  for (const keys of FORMS[n].fields) {
    const parts = String(m[keys.join("_")] ?? "").split(/[\/／,、\s]+/).filter(Boolean);
    if (parts.length !== keys.length) return { error: `「${fieldLabel(keys)}」は ${keys.length === 1 ? "数字1つ" : "「1/1」のように数字2つ"} で入れてください。` };
    for (const [n2, k] of keys.entries()) {
      const v = Number(parts[n2]);
      const [lo, hi] = k === "window" ? WINDOW_RANGE : COUNT_RANGE;
      if (!Number.isInteger(v) || v < lo || v > hi) return { error: `「${k === "window" ? "数える時間" : KINDS[k].label}」は ${lo}〜${hi} の整数で入れてください。` };
      out[k] = v;
    }
  }
  return { values: out };
}

export async function handlePanel(i, env) {
  const gid = i.guild_id;
  const uid = i.member?.user?.id;
  const id = i.data.custom_id ?? "";
  const [cfg, g] = await Promise.all([loadAn(env, gid), loadGuild(env, gid)]);
  if (g.error) return reply(`⚠️ サーバー情報を取得できませんでした(${g.error})。`);
  if (!canEdit(cfg, g.guild.owner_id, uid)) return reply(NO_PERM);
  const isOwner = uid === g.guild.owner_id;
  const update = async (note) => {
    if (await saveAn(env, gid, cfg)) await pokeGateway(env);
    return json({ type: 7, data: await antinukePanel(env, gid, note, { user: uid, g }) });
  };

  if (id === "an_p:trust") {
    if (!isOwner) return json({ type: 7, data: await antinukePanel(env, gid, "⚠️ 信頼するユーザーを変えられるのはオーナーだけです。", { user: uid, g }) });
    cfg.trusted = [...new Set(i.data.values ?? [])].filter((x) => x !== g.guild.owner_id).slice(0, MAX_TRUSTED);
    return update(`✅ 信頼するユーザーを ${cfg.trusted.length}人にしました。`);
  }
  if (id === "an_p:kinds") {
    const on = new Set(i.data.values ?? []);
    cfg.off = Object.keys(KINDS).filter((k) => !on.has(k));
    return update(`✅ 監視する操作を ${on.size}種類にしました。`);
  }
  if (id === "an_p:log") {
    cfg.logChannelId = i.data.values?.[0] ?? null;
    return update(cfg.logChannelId ? `✅ ログを <#${cfg.logChannelId}> に送ります。` : "✅ ログをセキュリティログに送ります。");
  }
  if (id === "an_p:on") {
    cfg.enabled = !cfg.enabled;
    return update(cfg.enabled ? "✅ Anti-Nuke をオンにしました。" : "Anti-Nuke をオフにしました。");
  }
  if (id === "an_p:dm") {
    cfg.ownerDm = !cfg.ownerDm;
    return update(cfg.ownerDm ? "✅ 事件のたびにオーナーへ DM を送ります。" : "オーナーへの DM を止めました。");
  }
  if (id === "an_p:m1" || id === "an_p:m2") return json(modal(id.slice(-1), cfg));
  if (id === "an_m:1" || id === "an_m:2") {
    const r = parseForm(id.slice(-1), i);
    if (r.error) return json({ type: 7, data: await antinukePanel(env, gid, `⚠️ ${r.error}`, { user: uid, g }) });
    for (const [k, v] of Object.entries(r.values)) {
      if (k === "window") cfg.window = v;
      else if (v === KINDS[k].count) delete cfg.counts[k];
      else cfg.counts[k] = v;
    }
    cfg.counts = { ...cfg.counts };
    return update("✅ 件数を保存しました。");
  }
  return reply("未対応の操作です。");
}

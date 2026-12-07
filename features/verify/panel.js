// /secure verify の編集パネル(管理者のみ)。/secure panel(features/secure)の一覧からも開く
//
// パネルの部品(最大5行):
//   1. 認証後に付与するロール(最大5)  2. 未認証ロール(参加時に付与・認証時に解除)  3. 方式
//   4. [参加時に付与: オン/オフ] [アカウント日数] [パネルの文面] [← 一覧に戻る]
//   5. 認証パネルを送るチャンネル(選ぶとすぐ送信)
import { dc, send, editOriginal } from "../../lib/discord.js";
import { json, reply, isAdmin } from "../../lib/interactions.js";
import { label, textInput, modalValues, str, appearanceModal, appearanceOf, noteEmbed } from "../../lib/ui.js";
import { roleProblems } from "../../lib/roles.js";
import { pokeGateway } from "../../lib/gateway.js";
import { loadVc, saveVc, isReady, joinActive, panelMessage, METHODS } from "./config.js";

const NO_PERM = "この操作には「管理者」権限が必要です。";
const R = (ids) => ids.map((id) => `<@&${id}>`).join(" ");
const JOIN_NOTE = "参加時の付与には、Gateway(Render)の環境変数 `ENABLE_GUILD_MEMBERS=1` と、Developer Portal の Server Members Intent が必要です(`/gateway check` で確認できます)。";
const HIDE_NOTE = "未認証の人から他のチャンネルを隠すには、各カテゴリ・チャンネルで未認証ロールの「チャンネルを見る」を拒否してください(`/channelrole panel` の deny でまとめて設定できます)。";

// /secure panel の一覧に出す1行
export async function verifySummary(env, gid) {
  const cfg = await loadVc(env, gid);
  if (!isReady(cfg)) return { ready: false, text: "⬜ 未導入(ロールが未設定)" };
  const parts = [`方式 ${METHODS[cfg.method]?.label ?? cfg.method}`];
  if (cfg.verifiedRoles.length) parts.push(`付与 ${R(cfg.verifiedRoles)}`);
  if (cfg.unverifiedRole) parts.push(`未認証 <@&${cfg.unverifiedRole}>${joinActive(cfg) ? "(参加時に付与)" : ""}`);
  return { ready: true, text: `✅ 導入済み — ${parts.join(" / ")}` };
}

// ---------- パネルの見た目 ----------
export async function verifyPanel(env, gid, note = "") {
  const cfg = await loadVc(env, gid);
  const lines = [
    `**方式:** ${METHODS[cfg.method]?.label ?? cfg.method} — ${METHODS[cfg.method]?.description ?? ""}`,
    `**認証後に付与:** ${cfg.verifiedRoles.length ? R(cfg.verifiedRoles) : "なし"}`,
    `**未認証ロール:** ${cfg.unverifiedRole ? `<@&${cfg.unverifiedRole}>(認証時に解除)` : "なし"}`,
    `**参加時に未認証ロールを付与:** ${cfg.joinRole ? (cfg.unverifiedRole ? "オン" : "オン ⚠️ 未認証ロールが未設定") : "オフ"}`,
    `**アカウント作成からの日数:** ${cfg.minAgeDays ? `${cfg.minAgeDays}日未満は認証不可` : "制限なし"}`,
    `**パネル:** ${cfg.panel.title}${cfg.channelId ? `(最後に送った先 <#${cfg.channelId}>)` : ""}`,
  ];
  if (cfg.joinRole) lines.push("", `※ ${JOIN_NOTE}`);
  if (cfg.unverifiedRole) lines.push("", `※ ${HIDE_NOTE}`);
  const def = (ids) => (ids.length ? { default_values: ids.map((id) => ({ id, type: "role" })) } : {});
  const button = (custom_id, text, style = 2) => ({ type: 2, style, custom_id, label: text });
  return {
    embeds: [
      {
        title: `🔐 認証 ${isReady(cfg) ? "✅" : "⬜"}`,
        description: lines.join("\n"),
        color: 0x57f287,
        footer: { text: "メニューの選択を外すと未設定に戻ります。文面を変えたら、パネルを送り直すと反映されます。" },
      },
      ...noteEmbed(note),
    ],
    components: [
      { type: 1, components: [{ type: 6, custom_id: "verify_p:roles", placeholder: "✅ 認証後に付与するロール(最大5)", min_values: 0, max_values: 5, ...def(cfg.verifiedRoles) }] },
      { type: 1, components: [{ type: 6, custom_id: "verify_p:unv", placeholder: "🚫 未認証ロール(参加時に付与・認証時に解除)", min_values: 0, max_values: 1, ...def(cfg.unverifiedRole ? [cfg.unverifiedRole] : []) }] },
      {
        type: 1,
        components: [
          {
            type: 3,
            custom_id: "verify_p:method",
            placeholder: "認証の方式",
            options: Object.entries(METHODS).map(([value, m]) => ({ label: m.label, value, description: m.description, default: value === cfg.method })),
          },
        ],
      },
      {
        type: 1,
        components: [
          button("verify_p:join", `👋 参加時に付与: ${cfg.joinRole ? "オン" : "オフ"}`, cfg.joinRole ? 3 : 2),
          button("verify_p:age", "📅 アカウント日数"),
          button("verify_p:edit", "✏️ パネルの文面"),
          button("sc:home", "← 一覧に戻る"),
        ],
      },
      { type: 1, components: [{ type: 8, custom_id: "verify_p:send", placeholder: "📨 認証パネルを送るチャンネル(選ぶとすぐ送信)", channel_types: [0, 5] }] },
    ],
    allowed_mentions: { parse: [] },
  };
}

// ---------- おまかせ導入(/secure panel から) ----------
// 未設定のものだけ作る: ロール「未認証」「認証済み」、未認証の人だけが見られるチャンネル「✅認証」。パネルを送り、参加時の付与をオンにする
export async function setupVerify(i, env) {
  const gid = i.guild_id;
  const cfg = await loadVc(env, gid);
  const headers = { "X-Audit-Log-Reason": encodeURIComponent(`/secure verify の導入 (${i.member.user.username})`) };
  const post = async (path, body, what) => {
    const r = await dc(env, path, { method: "POST", headers, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`${what}を作れませんでした(${r.status})。botに「ロールの管理」「チャンネルの管理」権限があるか確認してください`);
    return (await r.json()).id;
  };
  const made = [];

  if (!cfg.unverifiedRole) {
    cfg.unverifiedRole = await post(`/guilds/${gid}/roles`, { name: "未認証", permissions: "0" }, "ロール");
    made.push(`ロール <@&${cfg.unverifiedRole}>`);
  }
  if (!cfg.verifiedRoles.length) {
    cfg.verifiedRoles = [await post(`/guilds/${gid}/roles`, { name: "認証済み", permissions: "0" }, "ロール")];
    made.push(`ロール <@&${cfg.verifiedRoles[0]}>`);
  }
  if (!cfg.channelId) {
    const VIEW = 1n << 10n;
    const SEND = 1n << 11n;
    const HISTORY = 1n << 16n;
    const EMBED = 1n << 14n;
    cfg.channelId = await post(
      `/guilds/${gid}/channels`,
      {
        name: "✅認証",
        type: 0,
        topic: "ボタンを押して認証してください",
        position: 0,
        permission_overwrites: [
          { id: gid, type: 0, deny: String(VIEW) }, // 参加済みのメンバーには見せない
          { id: cfg.unverifiedRole, type: 0, allow: String(VIEW | HISTORY), deny: String(SEND) }, // 未認証の人は見るだけ
          { id: i.application_id, type: 1, allow: String(VIEW | SEND | EMBED | HISTORY) },
        ],
      },
      "チャンネル"
    );
    made.push(`チャンネル <#${cfg.channelId}>`);
  }
  cfg.joinRole = true;
  const changed = await saveVc(env, gid, cfg);
  if (changed) await pokeGateway(env);

  const r = await send(env, cfg.channelId, panelMessage(cfg));
  return [
    made.length ? `✅ 作成しました: ${made.join("、")}` : "必要なロール・チャンネルはすでにあります。",
    r.ok ? `✅ <#${cfg.channelId}> に認証パネルを送りました。参加時の未認証ロールの付与をオンにしました。` : `⚠️ 認証パネルを送れませんでした(${r.status})。`,
    `⚠️ ${HIDE_NOTE}`,
    `※ ${JOIN_NOTE}`,
  ].join("\n");
}

// ---------- 操作 ----------
const update = async (env, gid, note) => json({ type: 7, data: await verifyPanel(env, gid, note) });

const ageModal = (cfg) => ({
  type: 9,
  data: {
    custom_id: "verify_m:age",
    title: "アカウント作成からの日数",
    components: [label("この日数未満のアカウントは認証不可(0で制限なし、最大365)", textInput("days", { value: String(cfg.minAgeDays), max: 3 }))],
  },
});

export async function handlePanel(i, env, ctx) {
  if (!isAdmin(i)) return reply(NO_PERM);
  const gid = i.guild_id;
  const id = i.data.custom_id;
  const v = i.data.values ?? [];
  const cfg = await loadVc(env, gid);
  const set = async (patch, note = "") => {
    const changed = await saveVc(env, gid, { ...cfg, ...patch });
    if (changed) ctx.waitUntil(pokeGateway(env)); // 参加時の付与のオン・オフをすぐGatewayに伝える
    return update(env, gid, note);
  };
  // ロールを選んだら、botが付与・解除できるか確かめて注意を出す
  const checkRoles = async (ids) => {
    const { errors, warns } = await roleProblems(env, gid, ids);
    return [...errors.map((e) => `⚠️ ${e}`), ...warns].join("\n");
  };

  switch (id) {
    case "verify_p:roles": {
      const roles = v.filter((r) => r !== cfg.unverifiedRole);
      const note = roles.length < v.length ? "⚠️ 未認証ロールと同じロールは付与できないので外しました。" : "";
      return set({ verifiedRoles: roles }, [note, await checkRoles(roles)].filter(Boolean).join("\n"));
    }
    case "verify_p:unv": {
      const unv = v[0] ?? null;
      if (unv && cfg.verifiedRoles.includes(unv)) return update(env, gid, "⚠️ 認証後に付与するロールと同じロールは、未認証ロールにできません。");
      return set({ unverifiedRole: unv }, unv ? await checkRoles([unv]) : "");
    }
    case "verify_p:method":
      return set({ method: METHODS[v[0]] ? v[0] : "button" });
    case "verify_p:join": {
      const on = !cfg.joinRole;
      return set({ joinRole: on }, on ? (cfg.unverifiedRole ? `参加時に未認証ロールを付与します。\n※ ${JOIN_NOTE}` : "⚠️ 未認証ロールを選ぶと、参加時に付与されるようになります。") : "");
    }
    case "verify_p:age":
      return json(ageModal(cfg));
    case "verify_p:edit":
      return json(appearanceModal("verify_m:edit", "認証パネルの編集", cfg.panel));

    case "verify_m:age": {
      const d = Number(str(modalValues(i).days));
      if (!Number.isInteger(d) || d < 0 || d > 365) return update(env, gid, "⚠️ 0〜365 の整数で入力してください。");
      return set({ minAgeDays: d }, "保存しました。");
    }
    case "verify_m:edit":
      return set({ panel: appearanceOf(i) }, "保存しました。すでに送ったパネルは変わらないので、反映するには下のメニューでもう一度送ってください。");

    case "verify_p:send": {
      if (!v[0]) return update(env, gid);
      ctx.waitUntil(
        (async () => {
          const r = await send(env, v[0], panelMessage(cfg));
          if (r.ok) await saveVc(env, gid, { ...cfg, channelId: v[0] });
          const note = r.ok
            ? `✅ <#${v[0]}> に認証パネルを送信しました。${isReady(cfg) ? "" : "\n⚠️ ロールが未設定です。設定しないと認証できません。"}`
            : `⚠️ パネルを送れませんでした(${r.status})。botにそのチャンネルの「チャンネルを見る」「メッセージを送信」「埋め込みリンク」権限があるか確認してください。`;
          await editOriginal(i, await verifyPanel(env, gid, note));
        })()
      );
      return json({ type: 6 });
    }
    default:
      return reply("未対応の操作です。");
  }
}

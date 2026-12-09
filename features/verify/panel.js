// 認証の編集パネル(管理者のみ)。/secure panel(features/secure)の一覧のメニューから開く
//
// パネルの部品(最大5行):
//   1. 認証後に付与するロール(最大5)  2. 未認証ロール(参加時に付与・認証時に解除)  3. 方式
//   4. [参加時に付与: オン/オフ] [条件・再認証(アカウント日数・Web認証の Tor/VPN・警告時の自動再認証・再認証のお願い文)] [パネルの文面] [認証チャンネルの権限] [← 一覧に戻る]
//   5. 認証パネルを送るチャンネル(選ぶとすぐ送信。送り済みのチャンネルなら書き換え)
// 認証チャンネル(最後にパネルを送ったチャンネル)は、送ったとき・ロールの設定を変えたときに権限を自動設定する(誰も発言できない など。config.js channelRules)
// パネルの文面を変えたら、送信済みのパネル(lib/posted.js)も書き換える
import { dc, editOriginal } from "../../lib/discord.js";
import { json, reply, isAdmin } from "../../lib/interactions.js";
import { label, textInput, modalValues, str, appearanceModal, appearanceOf, noteEmbed } from "../../lib/ui.js";
import { direct } from "../../lib/memo.js";
import { roleProblems } from "../../lib/roles.js";
import { pokeGateway } from "../../lib/gateway.js";
import { putPanel, refreshPanels } from "../../lib/posted.js";
import { applyRules, rulesNote, toOverwrites } from "../../lib/special.js";
import { loadVc, saveVc, isReady, joinActive, panelMessage, channelRules, rulesText, METHODS, NET_POLICIES, REVERIFY_TEXT, REVERIFY_MAX } from "./config.js";
import { hashReady } from "./store.js";
import { RETENTION_DAYS } from "./web.js";
import { loadSecure } from "../secure/store.js";

const NO_PERM = "この操作には「管理者」権限が必要です。";
const R = (ids) => ids.map((id) => `<@&${id}>`).join(" ");
const JOIN_NOTE = "参加時の付与には、Gateway(Render)の環境変数 `ENABLE_GUILD_MEMBERS=1` と、Developer Portal の Server Members Intent が必要です(`/gateway check` で確認できます)。";
const NO_KEY_NOTE = "Web認証には、Worker のシークレット `VERIFY_HASH_KEY`(長いランダムな文字列)と、D1 のマイグレーション `010-verify-web.sql` が必要です。";
const HIDE_NOTE = "未認証の人から他のチャンネルを隠すには、各カテゴリ・チャンネルで未認証ロールの「チャンネルを見る」を拒否してください(`/channelrole panel` の deny でまとめて設定できます)。";

// 認証チャンネルの権限を設定する。{ note(結果の文), applied(設定できたか) } を返す
// force: 人の投稿があるチャンネルでも設定する(「🔒 チャンネルの権限」ボタン。一度設定したチャンネル cfg.permsChannel も同じ扱い)
async function applyChannel(env, gid, cfg, channelId, who, force = false) {
  if (!channelId) return { note: "", applied: false };
  const res = await applyRules(env, channelId, channelRules(cfg, gid, env.DISCORD_APP_ID), `/secure panel(認証): 認証チャンネルの権限 (${who})`, {
    force: force || cfg.permsChannel === channelId,
  });
  return { note: rulesNote(res, channelId, rulesText(cfg)), applied: res.ok && !res.skipped };
}

// /secure panel の一覧に出す1行
export async function verifySummary(env, gid, once = direct) {
  const cfg = await once(loadVc, env, gid);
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
    ...(cfg.method === "web" ? [`**Web認証:** Tor → ${NET_POLICIES[cfg.torPolicy]?.label} / VPN(推測)→ ${NET_POLICIES[cfg.vpnPolicy]?.label}(記録は${RETENTION_DAYS}日で消去)`] : []),
    `**再認証:** 警告時の自動 ${cfg.autoReverify ? `オン(Web認証の記録がない認証済みの人に、DM で再認証を求める)${cfg.method === "web" ? "" : " ⚠️ 方式が Web認証のときだけ動きます"}` : "オフ"} / お願い文 ${cfg.reverifyText ? "変更済み" : "既定"}(右クリック →「再認証させる」でも使う)`,
    `**パネル:** ${cfg.panel.title}${cfg.posts.length ? `(送信済み ${cfg.posts.map((p) => `<#${p.c}>`).join(" ")})` : ""}`,
    `**認証チャンネル:** ${cfg.channelId ? `<#${cfg.channelId}> — ${rulesText(cfg)}` : "未設定(パネルを送ったチャンネルになります)"}`,
  ];
  if (cfg.method === "web") {
    if (!hashReady(env)) lines.push("", `⚠️ ${NO_KEY_NOTE}`);
    if (!(await loadSecure(env, gid)).logChannelId) lines.push("", "⚠️ サブ垢の疑いがあるときの承認・拒否は、セキュリティログに出します。/secure panel でセキュリティログのチャンネルを設定してください(未設定だと、疑いのある人は認証できません)。");
  }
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
        footer: { text: "メニューの選択を外すと未設定に戻ります。パネルの文面を変えると、送信済みのパネルも書き換わります。" },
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
          button("verify_p:age", "⚙️ 条件・再認証"),
          button("verify_p:edit", "✏️ パネルの文面"),
          { ...button("verify_p:perms", "🔒 チャンネルの権限"), disabled: !cfg.channelId },
          button("sc:home", "← 一覧に戻る"),
        ],
      },
      { type: 1, components: [{ type: 8, custom_id: "verify_p:send", placeholder: "📨 認証パネルを送るチャンネル(選ぶとすぐ送信・権限も設定)", channel_types: [0, 5] }] },
    ],
    allowed_mentions: { parse: [] },
  };
}

// ---------- おまかせ導入(/secure panel から) ----------
// 未設定のものだけ作る: ロール「未認証」「認証済み」、未認証の人だけが見られるチャンネル「✅認証」。パネルを送り、参加時の付与をオンにする
export async function setupVerify(i, env) {
  const gid = i.guild_id;
  const cfg = await loadVc(env, gid);
  const headers = { "X-Audit-Log-Reason": encodeURIComponent(`/secure panel(認証): 導入 (${i.member.user.username})`) };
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
  cfg.joinRole = true;
  let perms = "";
  if (!cfg.channelId) {
    // 作るときに権限も付ける(未認証の人だけが見られて、誰も発言できない)
    cfg.channelId = await post(
      `/guilds/${gid}/channels`,
      { name: "✅認証", type: 0, topic: "ボタンを押して認証してください", position: 0, permission_overwrites: toOverwrites(channelRules(cfg, gid, i.application_id)) },
      "チャンネル"
    );
    made.push(`チャンネル <#${cfg.channelId}>(${rulesText(cfg)})`);
    cfg.permsChannel = cfg.channelId;
  } else {
    const a = await applyChannel(env, gid, cfg, cfg.channelId, i.member.user.username);
    perms = a.note;
    if (a.applied) cfg.permsChannel = cfg.channelId;
  }
  const changed = await saveVc(env, gid, cfg);
  if (changed) await pokeGateway(env);

  const r = await putPanel(env, cfg.posts, cfg.channelId, panelMessage(cfg));
  if (r.ok) await saveVc(env, gid, { ...cfg, posts: r.posts });
  return [
    made.length ? `✅ 作成しました: ${made.join("、")}` : "必要なロール・チャンネルはすでにあります。",
    perms,
    r.ok ? `✅ <#${cfg.channelId}> に認証パネルを送りました。参加時の未認証ロールの付与をオンにしました。` : `⚠️ 認証パネルを送れませんでした(${r.status})。`,
    `⚠️ ${HIDE_NOTE}`,
    `※ ${JOIN_NOTE}`,
  ]
    .filter(Boolean)
    .join("\n");
}

// ---------- 操作 ----------
const update = async (env, gid, note) => json({ type: 7, data: await verifyPanel(env, gid, note) });

// 条件・再認証: アカウント作成からの日数、Web認証の Tor・VPN の扱い、警告時の自動再認証、再認証のお願い文(モーダルの上限の5項目)
const policySelect = (id, value) => ({
  type: 3,
  custom_id: id,
  options: Object.entries(NET_POLICIES).map(([v, p]) => ({ label: p.label, value: v, description: p.description, default: v === value })),
});
const ageModal = (cfg) => ({
  type: 9,
  data: {
    custom_id: "verify_m:age",
    title: "認証の条件・再認証",
    components: [
      label("この日数未満のアカウントは認証不可(0で制限なし、最大365)", textInput("days", { value: String(cfg.minAgeDays), max: 3 })),
      label("Web認証: Tor からのとき", policySelect("tor", cfg.torPolicy)),
      label("Web認証: VPN・データセンター(推測)からのとき", policySelect("vpn", cfg.vpnPolicy)),
      label("警告されたら自動で再認証(Web認証の記録がない人)", {
        type: 3,
        custom_id: "auto",
        options: [
          { label: "オン", value: "on", description: "方式が Web認証のとき、記録のない認証済みの人に再認証を求める", default: cfg.autoReverify },
          { label: "オフ", value: "off", default: !cfg.autoReverify },
        ],
      }),
      {
        type: 18,
        label: "再認証のお願い文(DM の本文)",
        description: "空にすると既定の文。サーバー名・理由・認証パネルへのボタンは自動で付きます",
        component: { type: 4, custom_id: "rtext", style: 2, required: false, max_length: REVERIFY_MAX, placeholder: REVERIFY_TEXT.slice(0, 100), ...(cfg.reverifyText ? { value: cfg.reverifyText } : {}) },
      },
    ],
  },
});

export async function handlePanel(i, env, ctx) {
  if (!isAdmin(i)) return reply(NO_PERM);
  const gid = i.guild_id;
  const id = i.data.custom_id;
  const v = i.data.values ?? [];
  const cfg = await loadVc(env, gid);
  const who = i.member.user.username;
  const set = async (patch, note = "") => {
    const changed = await saveVc(env, gid, { ...cfg, ...patch });
    if (changed) ctx.waitUntil(pokeGateway(env)); // 参加時の付与のオン・オフをすぐGatewayに伝える
    return update(env, gid, note);
  };
  // 時間がかかる操作: 先に「変更なし」で応答して、work(結果の文を返す)のあとにパネルを書き換える
  const later = (work) => {
    ctx.waitUntil(
      (async () => {
        let note;
        try {
          note = await work();
        } catch (e) {
          console.error(e);
          note = `⚠️ 処理できませんでした(${e.message})`;
        }
        await editOriginal(i, await verifyPanel(env, gid, note));
      })()
    );
    return json({ type: 6 });
  };
  // ロールの設定を変えたら、認証チャンネルの権限も合わせる(誰が見られるかが変わるため)
  const setRoles = (patch, note) => {
    const next = { ...cfg, ...patch };
    return later(async () => {
      const first = await note();
      const a = await applyChannel(env, gid, next, next.channelId, who);
      if (a.applied) next.permsChannel = next.channelId;
      if (await saveVc(env, gid, next)) await pokeGateway(env);
      return [first, a.note].filter(Boolean).join("\n");
    });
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
      return setRoles({ verifiedRoles: roles }, async () => [note, await checkRoles(roles)].filter(Boolean).join("\n"));
    }
    case "verify_p:unv": {
      const unv = v[0] ?? null;
      if (unv && cfg.verifiedRoles.includes(unv)) return update(env, gid, "⚠️ 認証後に付与するロールと同じロールは、未認証ロールにできません。");
      return setRoles({ unverifiedRole: unv }, async () => (unv ? checkRoles([unv]) : ""));
    }
    case "verify_p:method": {
      const method = METHODS[v[0]] ? v[0] : "button";
      if (method === "web" && !hashReady(env)) return update(env, gid, `⚠️ ${NO_KEY_NOTE}`);
      return set({ method });
    }
    case "verify_p:join": {
      const on = !cfg.joinRole;
      return setRoles({ joinRole: on }, () =>
        on ? (cfg.unverifiedRole ? `参加時に未認証ロールを付与します。\n※ ${JOIN_NOTE}` : "⚠️ 未認証ロールを選ぶと、参加時に付与されるようになります。") : ""
      );
    }
    case "verify_p:age":
      return json(ageModal(cfg));
    case "verify_p:edit":
      return json(appearanceModal("verify_m:edit", "認証パネルの編集", cfg.panel));

    case "verify_m:age": {
      const m = modalValues(i);
      const d = Number(str(m.days));
      if (!Number.isInteger(d) || d < 0 || d > 365) return update(env, gid, "⚠️ 0〜365 の整数で入力してください。");
      const pol = (x, old) => (NET_POLICIES[x?.[0]] ? x[0] : old);
      const autoReverify = m.auto?.[0] ? m.auto[0] === "on" : cfg.autoReverify;
      const reverifyText = m.rtext === undefined ? cfg.reverifyText : str(m.rtext).slice(0, REVERIFY_MAX);
      const warn = autoReverify && cfg.method !== "web" ? "\n⚠️ 警告時の自動再認証は、方式が Web認証のときだけ動きます。" : "";
      return set({ minAgeDays: d, torPolicy: pol(m.tor, cfg.torPolicy), vpnPolicy: pol(m.vpn, cfg.vpnPolicy), autoReverify, reverifyText }, `保存しました。${warn}`);
    }
    case "verify_m:edit": {
      const next = { ...cfg, panel: appearanceOf(i) };
      return later(async () => {
        const { posts, note } = await refreshPanels(env, next.posts, panelMessage(next));
        await saveVc(env, gid, { ...next, posts });
        return ["保存しました。", note].filter(Boolean).join("\n");
      });
    }

    case "verify_p:perms":
      return later(async () => {
        const a = await applyChannel(env, gid, cfg, cfg.channelId, who, true);
        if (a.applied) await saveVc(env, gid, { ...cfg, permsChannel: cfg.channelId });
        return a.note;
      });

    case "verify_p:send": {
      if (!v[0]) return update(env, gid);
      return later(async () => {
        // 先に権限を設定する(@everyone から隠すとき、botが見られなくならないよう bot の分も付ける)
        const a = await applyChannel(env, gid, cfg, v[0], who);
        const r = await putPanel(env, cfg.posts, v[0], panelMessage(cfg));
        const permsChannel = a.applied ? v[0] : cfg.permsChannel;
        if (r.ok || a.applied) await saveVc(env, gid, { ...cfg, ...(r.ok ? { channelId: v[0], posts: r.posts } : {}), permsChannel });
        return [
          r.ok
            ? `✅ <#${v[0]}> の認証パネルを${r.edited ? "書き換えました" : "送信しました"}。${isReady(cfg) ? "" : "\n⚠️ ロールが未設定です。設定しないと認証できません。"}`
            : `⚠️ パネルを送れませんでした(${r.status})。botにそのチャンネルの「チャンネルを見る」「メッセージを送信」「埋め込みリンク」権限があるか確認してください。`,
          a.note,
        ].join("\n");
      });
    }
    default:
      return reply("未対応の操作です。");
  }
}

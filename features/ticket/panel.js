// チケットの編集パネル(管理者のみ)。カテゴリ・ログチャンネル・対応ロールはメニュー、数値は入力欄、文面はモーダルで編集する
// /secure panel(features/secure)の一覧からも開く。「← 一覧に戻る」は sc:home(features/secure が処理する)
//
// パネルの部品(最大5行):
//   1. カテゴリ  2. ログチャンネル  3. 対応ロール   … 選択を外すと未設定に戻る
//      対応ロールを変えると、ticket-log と開いているチケットの閲覧権限も付け替える(staff.js)
//   4. [クールタイム・同時数・画像欄] [パネルの文面] [フォームの文面] [チャンネルの権限] [← 一覧に戻る]
//   5. パネルを送るチャンネル(選ぶとすぐ送信。送り済みのチャンネルなら書き換え)
// パネルを置くチャンネルは、送ったときに権限を自動設定する(誰も発言できない。config.js channelRules)
// パネルの文面を変えたら、送信済みのパネル(lib/posted.js)も書き換える
import { dc, editOriginal } from "../../lib/discord.js";
import { putPanel, refreshPanels } from "../../lib/posted.js";
import { applyRules, rulesNote } from "../../lib/special.js";
import { json, reply, isAdmin } from "../../lib/interactions.js";
import { appearanceOf, noteEmbed } from "../../lib/ui.js";
import { direct } from "../../lib/memo.js";
import { syncStaffRole } from "./staff.js";
import { PERM, loadTc, saveTc, str, label, textInput, modalValues, findMissing, panelMessage, panelModal, formModal, channelRules, RULES_TEXT } from "./config.js";

const NO_PERM = "この操作には「管理者」権限が必要です。";
const COLOR = 0x5865f2;

// 導入済みか(ログチャンネルがないとチケットを作れない)
export const isReady = (cfg) => Boolean(cfg.logChannelId);

// /secure panel の一覧に出す1行
export async function ticketSummary(env, gid, once = direct) {
  const cfg = await once(loadTc, env, gid);
  if (!isReady(cfg)) return { ready: false, text: "⬜ 未導入(ログチャンネルが未設定)" };
  return {
    ready: true,
    text: `✅ 導入済み — ログ <#${cfg.logChannelId}>${cfg.categoryId ? ` / カテゴリ <#${cfg.categoryId}>` : ""}${cfg.staffRoleId ? ` / 対応 <@&${cfg.staffRoleId}>` : ""}`,
  };
}

// ---------- パネルの見た目 ----------
// check が true のときだけ、設定したチャンネル・ロールが消えていないか確かめる(Discord APIを呼ぶので、開いたときだけ)
export async function ticketPanel(env, gid, note = "", { check = false } = {}) {
  const cfg = await loadTc(env, gid);
  const gone = check ? await findMissing(env, gid, cfg) : {};
  const warn = (flag) => (flag ? " ⚠️ 見つかりません(選び直してください)" : "");
  // 消えたものをメニューの初期値に入れると表示できないので外す
  const def = (id, type, missing) => (id && !missing ? { default_values: [{ id, type }] } : {});

  const lines = [
    `**ログチャンネル:** ${cfg.logChannelId ? `<#${cfg.logChannelId}>${warn(gone.log)}` : "⚠️ 未設定(未設定だとチケットを作れません)"}`,
    `**カテゴリ:** ${cfg.categoryId ? `<#${cfg.categoryId}>${warn(gone.category)}` : "未設定(サーバーの一番上に作成)"}`,
    `**対応ロール:** ${cfg.staffRoleId ? `<@&${cfg.staffRoleId}>${warn(gone.staff)}` : "未設定"}`,
    `**クールタイム:** ${cfg.cooldownMin ? `${cfg.cooldownMin}分` : "なし"}　**同時に開ける数:** ${cfg.maxOpen}　**画像添付欄:** ${cfg.useFile ? "あり" : "なし"}`,
    `**パネル:** ${cfg.panel.title}${cfg.posts.length ? `(送信済み ${cfg.posts.map((p) => `<#${p.c}>`).join(" ")} — ${RULES_TEXT})` : ""}`,
  ];
  const button = (custom_id, text, style = 2) => ({ type: 2, style, custom_id, label: text });
  return {
    embeds: [
      {
        title: `🎫 チケット ${isReady(cfg) ? "✅" : "⬜"}`,
        description: lines.join("\n"),
        color: COLOR,
        footer: { text: "メニューの選択を外すと未設定に戻ります。パネルの文面を変えると、送信済みのパネルも書き換わります。" },
      },
      ...noteEmbed(note),
    ],
    components: [
      { type: 1, components: [{ type: 8, custom_id: "ticket_p:cat", placeholder: "📁 チケットを作るカテゴリ", min_values: 0, max_values: 1, channel_types: [4], ...def(cfg.categoryId, "channel", gone.category) }] },
      { type: 1, components: [{ type: 8, custom_id: "ticket_p:log", placeholder: "📝 閉じたときに会話ログを送るチャンネル", min_values: 0, max_values: 1, channel_types: [0, 5], ...def(cfg.logChannelId, "channel", gone.log) }] },
      { type: 1, components: [{ type: 6, custom_id: "ticket_p:staff", placeholder: "👮 チケットを見られる対応ロール", min_values: 0, max_values: 1, ...def(cfg.staffRoleId, "role", gone.staff) }] },
      {
        type: 1,
        components: [
          button("ticket_p:num", "⚙️ クールタイム・同時数・画像欄"),
          button("ticket_p:editpanel", "✏️ パネルの文面"),
          button("ticket_p:editform", "✏️ フォームの文面"),
          { ...button("ticket_p:perms", "🔒 チャンネルの権限"), disabled: !cfg.posts.length },
          button("sc:home", "← 一覧に戻る"),
        ],
      },
      { type: 1, components: [{ type: 8, custom_id: "ticket_p:send", placeholder: "📨 チケット作成パネルを送るチャンネル(選ぶとすぐ送信・権限も設定)", channel_types: [0, 5] }] },
    ],
    allowed_mentions: { parse: [] },
  };
}

// ---------- おまかせ導入(/secure panel から) ----------
// 未設定のものだけ作る: カテゴリ「🎫 チケット」と、その中の非公開のログチャンネル「ticket-log」
export async function setupTicket(i, env) {
  const gid = i.guild_id;
  const cfg = await loadTc(env, gid);
  const reason = { "X-Audit-Log-Reason": encodeURIComponent(`/secure panel(チケット): 導入 (${i.member.user.username})`) };
  const made = [];
  const create = async (body) => {
    const r = await dc(env, `/guilds/${gid}/channels`, { method: "POST", headers: reason, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`チャンネルを作れませんでした(${r.status})。botに「チャンネルの管理」権限があるか確認してください`);
    return (await r.json()).id;
  };

  if (!cfg.categoryId) {
    cfg.categoryId = await create({ name: "🎫 チケット", type: 4 });
    made.push(`カテゴリ <#${cfg.categoryId}>`);
  }
  if (!cfg.logChannelId) {
    cfg.logChannelId = await create({
      name: "ticket-log",
      type: 0,
      parent_id: cfg.categoryId,
      topic: "チケットを閉じたときの会話ログ(管理者・対応ロールのみ)",
      permission_overwrites: [
        { id: gid, type: 0, deny: "1024" },
        { id: i.application_id, type: 1, allow: PERM },
        ...(cfg.staffRoleId ? [{ id: cfg.staffRoleId, type: 0, allow: PERM }] : []),
      ],
    });
    made.push(`ログチャンネル <#${cfg.logChannelId}>`);
  }
  await saveTc(env, gid, cfg);
  return made.length
    ? `✅ 作成しました: ${made.join("、")}\n最後に、下のメニューでチケット作成パネルを送るチャンネルを選んでください。`
    : "すでに設定されています。";
}

// ---------- 操作 ----------
const update = async (env, gid, note) => json({ type: 7, data: await ticketPanel(env, gid, note) });

const numModal = (cfg) => ({
  type: 9,
  data: {
    custom_id: "ticket_m:num",
    title: "クールタイム・同時数・画像欄",
    components: [
      label("クールタイム(分。0でなし、最大1440)", textInput("cooldown", { value: String(cfg.cooldownMin), max: 4 })),
      label("1人が同時に開けるチケット数(1〜5)", textInput("max_open", { value: String(cfg.maxOpen), max: 1 })),
      label("起票フォームの画像添付欄", {
        type: 3,
        custom_id: "use_file",
        options: [
          { label: "あり", value: "1", default: cfg.useFile },
          { label: "なし", value: "0", default: !cfg.useFile },
        ],
      }),
    ],
  },
});

export async function handlePanel(i, env, ctx) {
  if (!isAdmin(i)) return reply(NO_PERM);
  const gid = i.guild_id;
  const id = i.data.custom_id;
  const v = i.data.values ?? [];
  const cfg = await loadTc(env, gid);
  const who = i.member.user.username;
  const set = async (patch, note = "") => {
    await saveTc(env, gid, { ...cfg, ...patch });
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
        await editOriginal(i, await ticketPanel(env, gid, note));
      })()
    );
    return json({ type: 6 });
  };
  // パネルを置くチャンネルの権限を設定する。{ note, applied }
  const applyChannel = async (channelId, force = false) => {
    const res = await applyRules(env, channelId, channelRules(gid, env.DISCORD_APP_ID), `/secure panel(チケット): パネルのチャンネルの権限 (${who})`, {
      force: force || cfg.permsChannels.includes(channelId),
    });
    return { note: rulesNote(res, channelId, RULES_TEXT), applied: res.ok && !res.skipped };
  };
  const withPerms = (list, id) => [id, ...list.filter((x) => x !== id)].slice(0, 10);

  switch (id) {
    case "ticket_p:cat":
      return set({ categoryId: v[0] ?? null });
    case "ticket_p:log":
      return set({ logChannelId: v[0] ?? null }, v[0] ? "" : "⚠️ ログチャンネルが未設定だと、チケットを作れません。");
    case "ticket_p:staff": {
      // ticket-log と開いているチケットの閲覧権限も付け替える(何回かDiscord APIを呼ぶので、先に「変更なし」で応答する)
      const next = v[0] ?? null;
      if (next === cfg.staffRoleId) return update(env, gid);
      await saveTc(env, gid, { ...cfg, staffRoleId: next });
      ctx.waitUntil(
        (async () => {
          let note;
          try {
            note = await syncStaffRole(env, gid, cfg, cfg.staffRoleId, next, i.member.user.username);
          } catch (e) {
            console.error(e);
            note = `⚠️ 閲覧権限を更新できませんでした(${e.message})`;
          }
          await editOriginal(i, await ticketPanel(env, gid, note));
        })()
      );
      return json({ type: 6 });
    }
    case "ticket_p:num":
      return json(numModal(cfg));
    case "ticket_p:editpanel":
      return json(panelModal(cfg));
    case "ticket_p:editform":
      return json(formModal(cfg));

    case "ticket_m:num": {
      const m = modalValues(i);
      const cd = Number(str(m.cooldown));
      const mo = Number(str(m.max_open));
      if (!Number.isInteger(cd) || cd < 0 || cd > 1440) return update(env, gid, "⚠️ クールタイムは 0〜1440 の整数で入力してください。");
      if (!Number.isInteger(mo) || mo < 1 || mo > 5) return update(env, gid, "⚠️ 同時に開ける数は 1〜5 の整数で入力してください。");
      const useFile = Array.isArray(m.use_file) ? m.use_file[0] === "1" : cfg.useFile;
      return set({ cooldownMin: cd, maxOpen: mo, useFile }, "保存しました。");
    }
    case "ticket_edit_panel": {
      const next = { ...cfg, panel: appearanceOf(i) };
      return later(async () => {
        const { posts, note } = await refreshPanels(env, next.posts, panelMessage(next));
        await saveTc(env, gid, { ...next, posts });
        return ["保存しました。", note].filter(Boolean).join("\n");
      });
    }
    case "ticket_p:perms":
      return later(async () => {
        const notes = [];
        let permsChannels = cfg.permsChannels;
        for (const p of cfg.posts) {
          const a = await applyChannel(p.c, true);
          if (a.applied) permsChannels = withPerms(permsChannels, p.c);
          notes.push(a.note);
        }
        await saveTc(env, gid, { ...cfg, permsChannels });
        return notes.join("\n");
      });
    case "ticket_edit_form": {
      const m = modalValues(i);
      const form = { modalTitle: str(m.modalTitle), subjectLabel: str(m.subjectLabel), bodyLabel: str(m.bodyLabel), fileLabel: str(m.fileLabel), welcome: str(m.welcome) };
      return set({ form }, "保存しました。次にチケットを作るときから反映されます。");
    }

    case "ticket_p:send": {
      if (!v[0]) return update(env, gid);
      return later(async () => {
        const a = await applyChannel(v[0]);
        const r = await putPanel(env, cfg.posts, v[0], panelMessage(cfg));
        await saveTc(env, gid, { ...cfg, posts: r.posts, permsChannels: a.applied ? withPerms(cfg.permsChannels, v[0]) : cfg.permsChannels });
        return [
          r.ok
            ? `✅ <#${v[0]}> のパネルを${r.edited ? "書き換えました" : "送信しました"}。${isReady(cfg) ? "" : "\n⚠️ ログチャンネルが未設定です。設定しないとチケットを作れません。"}`
            : `⚠️ パネルを送れませんでした(${r.status})。botにそのチャンネルの「チャンネルを見る」「メッセージを送信」「埋め込みリンク」権限があるか確認してください。`,
          a.note,
        ].join("\n");
      });
    }
    default:
      return reply("未対応の操作です。");
  }
}

// /bump panel の編集パネル(要「サーバーの管理」権限)
//
// パネルの部品:
//   1. 通知チャンネル  2. メンションロール(選択を外すとなし)  3. 対象の掲示板
//   4. [🔎 過去のbumpを探す] [🔄 更新] [⏹️ 停止]
// 通知チャンネルを選ぶと設定を作り、次のcron(1分以内)から監視を始める。停止は別メッセージで確認してから設定を消す
import { BOARDS } from "./boards.js";
import { fmt } from "../../lib/page.js";
import { dc, editOriginal } from "../../lib/discord.js";
import { pokeGateway } from "../../lib/gateway.js";
import { json, reply, canManage } from "../../lib/interactions.js";
import { noteEmbed } from "../../lib/ui.js";
import { loadCfg, saveCfg, loadGuildState, deleteGuild, deleteBoards, boardsOf } from "./store.js";
import { backfill } from "./notify.js";

const NO_PERM = "この操作には「サーバーの管理」権限が必要です。";
const MENTION_NOTE = "※ ロールが「メンション不可」の場合は、botに「@everyone、@here、全てのロールにメンション」権限が必要です。";
const button = (custom_id, text, style = 2, disabled = false) => ({ type: 2, style, custom_id, label: text, disabled });

// ---------- パネルの見た目 ----------
export async function bumpPanel(env, gid, note = "") {
  const c = (await loadCfg(env))[gid];
  const on = Boolean(c);
  const boards = on ? boardsOf(c) : BOARDS;
  const lines = [
    `**通知チャンネル:** ${on ? `<#${c.channelId}>` : "未設定(下のメニューで選ぶと監視を始めます)"}`,
    `**メンションロール:** ${c?.roleId ? `<@&${c.roleId}>` : "なし"}`,
    `**対象の掲示板:** ${boards.map((b) => b.name).join("・")}`,
  ];
  if (on) {
    const gs = await loadGuildState(env, gid);
    const now = Date.now();
    lines.push("", "**状態**");
    for (const b of boards) {
      const s = gs[b.key];
      // notifying は通知の送信中(送信に失敗して再試行を待っている場合も含む)
      if (s?.phase === "cooldown" || s?.phase === "notifying") {
        const at = s.bumpedAt + b.cooldownMs;
        lines.push(`${b.name}: ${at > now ? `${fmt(at)} に通知予定` : "まもなく通知"}`);
      } else lines.push(`${b.name}: bump待ち`);
    }
  }
  if (c?.roleId) lines.push("", MENTION_NOTE);

  const keys = new Set(boards.map((b) => b.key));
  return {
    embeds: [
      {
        title: `📣 bump通知 ${on ? "✅" : "⬜"}`,
        description: lines.join("\n").slice(0, 4000),
        color: 8900346,
        footer: { text: "bumpを検知すると感謝メッセージを送り、2時間後に通知します。" },
      },
      ...noteEmbed(note),
    ],
    components: [
      {
        type: 1,
        components: [
          {
            type: 8,
            custom_id: "bump:ch",
            placeholder: "📣 通知チャンネル",
            min_values: 1,
            max_values: 1,
            channel_types: [0, 5],
            ...(on ? { default_values: [{ id: c.channelId, type: "channel" }] } : {}),
          },
        ],
      },
      {
        type: 1,
        components: [
          {
            type: 6,
            custom_id: "bump:role",
            placeholder: on ? "🔔 メンションするロール(選択を外すとメンションなし)" : "🔔 メンションするロール(先に通知チャンネルを選択)",
            min_values: 0,
            max_values: 1,
            disabled: !on,
            ...(c?.roleId ? { default_values: [{ id: c.roleId, type: "role" }] } : {}),
          },
        ],
      },
      {
        type: 1,
        components: [
          {
            type: 3,
            custom_id: "bump:boards",
            placeholder: "📋 対象の掲示板",
            min_values: 1,
            max_values: BOARDS.length,
            disabled: !on,
            options: BOARDS.map((b) => ({ label: b.name, value: b.key, default: keys.has(b.key) })),
          },
        ],
      },
      {
        type: 1,
        components: [
          button("bump:backfill", "🔎 過去のbumpを探す", 2, !on),
          button("bump:refresh", "🔄 更新"),
          button("bump:off", "⏹️ 停止", 4, !on),
        ],
      },
    ],
    allowed_mentions: { parse: [] },
  };
}

// ---------- 操作 ----------
const update = async (env, gid, note) => json({ type: 7, data: await bumpPanel(env, gid, note) });

export async function handlePanel(i, env, ctx) {
  if (!canManage(i)) return reply(NO_PERM);
  const gid = i.guild_id;
  const id = i.data.custom_id;
  const v = i.data.values ?? [];

  // 停止の確認(パネルとは別の確認用メッセージ)
  if (id === "bump:offno") return json({ type: 7, data: { content: "キャンセルしました。", embeds: [], components: [] } });
  if (id === "bump:offok") {
    const cfg = await loadCfg(env);
    if (!cfg[gid]) return json({ type: 7, data: { content: "すでに停止しています。", components: [] } });
    delete cfg[gid];
    await saveCfg(env, cfg);
    await deleteGuild(env, gid);
    ctx.waitUntil(pokeGateway(env));
    return json({ type: 7, data: { content: "bump通知を停止して、設定を削除しました。再開するときは /bump panel で通知チャンネルを選んでください。", components: [] } });
  }

  const cfg = await loadCfg(env);
  const c = cfg[gid];
  // 保存して、Gatewayに転送先の一覧の取り直しを頼む(3秒以内に返すため、待たない)
  const save = async (next, note) => {
    cfg[gid] = next;
    await saveCfg(env, cfg);
    ctx.waitUntil(pokeGateway(env));
    return update(env, gid, note);
  };

  switch (id) {
    case "bump:ch": {
      const channelId = v[0];
      if (!channelId) return update(env, gid);
      // 3秒以内に返す必要があるので、確認は1回だけ(メッセージを読めるか)
      const probe = await dc(env, `/channels/${channelId}/messages?limit=1`);
      const note = [
        c ? `通知チャンネルを <#${channelId}> にしました。` : `<#${channelId}> で監視を始めます(次のcron、1分以内)。過去のbumpから予約したいときは「🔎 過去のbumpを探す」を押してください。`,
        probe.ok ? "" : "⚠️ このチャンネルのメッセージを読めませんでした。botに「チャンネルを見る」「メッセージ履歴を読む」「メッセージを送信」権限があるか確認してください。",
      ]
        .filter(Boolean)
        .join("\n");
      return save({ channelId, roleId: c?.roleId ?? null, boards: c?.boards }, note);
    }
    case "bump:role":
      if (!c) return update(env, gid, "⚠️ 先に通知チャンネルを選んでください。");
      return save({ ...c, roleId: v[0] ?? null }, v[0] ? `メンションロールを <@&${v[0]}> にしました。` : "メンションなしにしました。");
    case "bump:boards": {
      if (!c) return update(env, gid, "⚠️ 先に通知チャンネルを選んでください。");
      const keys = BOARDS.map((b) => b.key).filter((k) => v.includes(k));
      if (!keys.length) return update(env, gid, "⚠️ 掲示板を1つ以上選んでください。");
      // 外した掲示板の状態は消す(あとで戻したときに、古い待機から通知しないように)
      const removed = boardsOf(c).map((b) => b.key).filter((k) => !keys.includes(k));
      if (removed.length) await deleteBoards(env, gid, removed);
      return save({ ...c, boards: keys.length === BOARDS.length ? undefined : keys }, "対象の掲示板を保存しました。");
    }
    case "bump:backfill": {
      if (!c) return update(env, gid, "⚠️ 先に通知チャンネルを選んでください。");
      // 履歴の取得に時間がかかるので、先に「変更なし」で応答して、あとからパネルを書き換える
      // 状態の書き換えは D1 の条件付きUPDATE/UPSERT なので、cronやGatewayと同時でも互いを潰さない
      ctx.waitUntil(
        (async () => {
          let note;
          try {
            const { lines } = await backfill(env, gid, c, BOARDS.map((b) => b.key));
            note = lines.join("\n") || "対象の掲示板がありません。";
          } catch (e) {
            note = `⚠️ 失敗しました（${e.message}）`;
          }
          await editOriginal(i, await bumpPanel(env, gid, note));
        })()
      );
      return json({ type: 6 });
    }
    case "bump:refresh":
      return update(env, gid);
    case "bump:off":
      // 設定が消えるので、別メッセージで確認する
      return json({
        type: 4,
        data: {
          flags: 64,
          content: "bump通知を停止して、設定(通知チャンネル・メンションロール・通知の予定)を削除します。よろしいですか?",
          allowed_mentions: { parse: [] },
          components: [{ type: 1, components: [button("bump:offok", "停止する", 4), button("bump:offno", "キャンセル")] }],
        },
      });
    default:
      return reply("未対応の操作です。");
  }
}

// Anti-Join Raid の編集パネル(管理者のみ)。/secure panel(features/secure)の一覧のメニューから開く
//   1. 強さ(プリセット)  2. 検知したときの対応(複数。選ばなければログだけ)  3. 対応を続ける時間  4. ログチャンネル
//   5. [オン/オフ] [📈 ふだんとの比較: オン/オフ] [⏹ 対応を終える(対応中だけ)] [← 一覧に戻る]
// custom_id: jr_p:…(パネル)/ jr_b:…(ログのボタン。core.js)
import { editOriginal } from "../../lib/discord.js";
import { json, reply, isAdmin } from "../../lib/interactions.js";
import { noteEmbed } from "../../lib/ui.js";
import { direct } from "../../lib/memo.js";
import { pokeGateway } from "../../lib/gateway.js";
import { RAID_PRESETS, RAID_POINTS, RAID_FACTORS } from "../joingate/rules.js";
import { loadJr, saveJr, RESPONSES, responseOf, DURATIONS, durationLabel } from "./config.js";
import { loadActive } from "./state.js";
import { endRaid } from "./core.js";

const NO_PERM = "この操作には「管理者」権限が必要です。";
const NOTE =
  "参加を見るには、Gateway(Render)が動いていて、Developer Portal の **Server Members Intent** と、Render の環境変数 `ENABLE_GUILD_MEMBERS=1` が必要です。「招待を一時停止」には、botの「サーバーの管理」権限が必要です。";

const responsesText = (cfg) => (cfg.responses.length ? cfg.responses.map((v) => responseOf(v).label).join(" / ") : "ログだけ");

// /secure panel の一覧に出す1行
export async function joinraidSummary(env, gid, once = direct) {
  const cfg = await once(loadJr, env, gid);
  if (!cfg.enabled) return { ready: false, text: "⬜ オフ" };
  return { ready: true, text: `✅ オン — 強さ ${RAID_PRESETS[cfg.preset].label} / ${responsesText(cfg)}` };
}

const button = (custom_id, text, style = 2, disabled = false) => ({ type: 2, style, custom_id, label: text, disabled });
const ts = (ms) => `<t:${Math.floor(ms / 1000)}:t>(<t:${Math.floor(ms / 1000)}:R>)`;

export async function joinraidPanel(env, gid, note = "", cfg = null) {
  cfg ??= await loadJr(env, gid);
  const active = await loadActive(env, gid);
  const p = RAID_PRESETS[cfg.preset];
  const points = Object.entries(RAID_POINTS).map(([k, v]) => `${RAID_FACTORS[k]} +${v}`).join(" / ");
  const lines = [
    `**状態:** ${cfg.enabled ? "オン" : "オフ"}${active ? ` — 🌊 **対応中**(${ts(active.until)}まで${active.did.length ? `。${active.did.map((v) => responseOf(v)?.label).join("・")}` : ""})` : ""}`,
    `**強さ:** ${p.label} — ライン **${p.line}** / 10秒で **${p.decay}** 減る`,
    `**ふだんとの比較(${p.sigma}σ):** ${cfg.spike ? "オン" : "オフ"}`,
    `**検知したときの対応:** ${responsesText(cfg)}(ログは常に送ります)`,
    `**対応を続ける時間:** ${durationLabel(cfg.durationMin)}`,
    `**ログ:** ${cfg.logChannelId ? `<#${cfg.logChannelId}>` : "セキュリティログ"}`,
    "",
    "参加ごとにサーバーの **参加の Heat** がたまり、時間で減ります。ラインを超えたら大量参加(レイド)とみなし、ログを送って、選んだ対応を行います。対応はログのボタンやこのパネルから早めに終えられ、時間がたつと自動で元に戻ります。",
    `加点: ${points}(Join Gate の条件はオンのときだけ。「${RAID_FACTORS.spike}」はふだんとの比較がオンのときだけ)`,
    "ふだんとの比較: 1分ごとの参加の数を6時間ぶん覚え(人数だけ)、ふだんの分を差し引いて数えます(参加の多いサーバーでの誤検知を防ぐ)。直近1分の参加が「平均 + 標準偏差 × σ」以上なら、超えた分に応じて多めに加点します(+10〜30)。Gateway の再起動のあと2分は検知せず、σの判定は30分たってからです。",
    "",
    `※ ${NOTE}`,
  ];
  return {
    embeds: [{ title: `🌊 Anti-Join Raid ${cfg.enabled ? "✅" : "⬜"}`, description: lines.join("\n").slice(0, 4000), color: 0x3498db }, ...noteEmbed(note)],
    components: [
      {
        type: 1,
        components: [
          {
            type: 3,
            custom_id: "jr_p:preset",
            placeholder: "強さ",
            options: Object.entries(RAID_PRESETS).map(([value, x]) => ({ label: `強さ: ${x.label}`, value, description: `ライン ${x.line} / 10秒で ${x.decay} 減る / ${x.sigma}σ(およそ${Math.ceil(x.line / RAID_POINTS.join)}人が一度に参加で検知)`, default: value === cfg.preset })),
          },
        ],
      },
      {
        type: 1,
        components: [
          {
            type: 3,
            custom_id: "jr_p:resp",
            placeholder: "検知したときの対応(選ばなければログだけ)",
            min_values: 0,
            max_values: RESPONSES.length,
            options: RESPONSES.map((r) => ({ label: r.label, value: r.value, description: r.description.slice(0, 100), default: cfg.responses.includes(r.value) })),
          },
        ],
      },
      { type: 1, components: [{ type: 3, custom_id: "jr_p:dur", placeholder: "対応を続ける時間", options: DURATIONS.map((d) => ({ label: `対応を続ける時間: ${d.label}`, value: String(d.min), default: d.min === cfg.durationMin })) }] },
      {
        type: 1,
        components: [
          {
            type: 8,
            custom_id: "jr_p:log",
            placeholder: "📝 ログの送り先(未選択ならセキュリティログ)",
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
          button("jr_p:on", cfg.enabled ? "🌊 オン" : "⬜ オフ", cfg.enabled ? 3 : 2),
          button("jr_p:spike", `📈 ふだんとの比較: ${cfg.spike ? "オン" : "オフ"}`, cfg.spike ? 1 : 2),
          button("jr_p:end", "⏹ 対応を終える", 4, !active),
          button("sc:home", "← 一覧に戻る"),
        ],
      },
    ],
    allowed_mentions: { parse: [] },
  };
}

export async function handlePanel(i, env, ctx) {
  if (!isAdmin(i)) return reply(NO_PERM);
  const gid = i.guild_id;
  const id = i.data.custom_id;
  const v = i.data.values ?? [];
  const cfg = await loadJr(env, gid);
  const main = async (patch, note = "") => {
    const next = patch ? { ...cfg, ...patch } : cfg;
    // 値が変わったときだけ保存する(KV の書き込みを減らす)。Gateway に渡す内容が変わったら、すぐ取り直してもらう
    if (patch && JSON.stringify(next) !== JSON.stringify(cfg) && (await saveJr(env, gid, next))) ctx.waitUntil(pokeGateway(env));
    return json({ type: 7, data: await joinraidPanel(env, gid, note, next) });
  };

  switch (id) {
    case "jr_p:on":
      return main({ enabled: !cfg.enabled }, cfg.enabled ? "オフにしました(対応中のものは、時間がたつと元に戻ります)。" : "オンにしました。Gateway が数秒〜15分で設定を取り直すと、見張りを始めます。");
    case "jr_p:spike":
      return main({ spike: !cfg.spike });
    case "jr_p:preset":
      return main({ preset: RAID_PRESETS[v[0]] ? v[0] : "normal" });
    case "jr_p:resp":
      return main({ responses: v.filter(responseOf) }, v.includes("invites") ? "「招待を一時停止」には、botの「サーバーの管理」権限が必要です(/secure panel の「🔑 botの権限」で確認できます)。" : "");
    case "jr_p:dur": {
      const min = Number(v[0]);
      return main({ durationMin: DURATIONS.some((d) => d.min === min) ? min : cfg.durationMin });
    }
    case "jr_p:log":
      return main({ logChannelId: v[0] ?? null });
    case "jr_p:end": {
      // 招待の解除・ログの書き換えで Discord API を4回まで使うので、先に応答してから行う
      ctx.waitUntil(
        endRaid(env, gid, i.member.user.username).then(
          async (msg) => editOriginal(i, await joinraidPanel(env, gid, msg, cfg)),
          async (e) => editOriginal(i, await joinraidPanel(env, gid, `⚠️ 失敗しました(${e.message})`, cfg))
        )
      );
      return json({ type: 6 });
    }
    default:
      return reply("未対応の操作です。");
  }
}

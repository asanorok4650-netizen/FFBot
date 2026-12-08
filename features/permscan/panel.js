// 権限スキャンのパネル(管理者のみ)。/secure panel(features/secure)の一覧のメニューから開く
// 高度な権限(管理者・サーバーの管理・ロールの管理 など。config.js DANGER)を持つロールを探して警告し、選んだロールから権限を外せる
//
// パネルの部品:
//   1. 権限を外すロール   2. 外す権限(ロールを選ぶと出る。最初は全部選択)   3. 対象外にするロール(最大10)
//   4. [🗑️ 権限を外す] [↩️ 元に戻す] [🤖 Botロール: 除外/対象] [🔄 再スキャン] [← 一覧に戻る]
// 選んだロール・権限は custom_id に入れて持ち回る(保存しない): permscan_p:bits:<ロール> / permscan_p:strip:<ロール>:<権限(36進数)> / permscan_p:undo:<ロール>:<権限>
import { dc, editOriginal } from "../../lib/discord.js";
import { json, reply, isAdmin } from "../../lib/interactions.js";
import { noteEmbed } from "../../lib/ui.js";
import { direct, getJson } from "../../lib/memo.js";
import { secureLog } from "../secure/store.js";
import { loadPc, savePc, scan, DANGER_ALL, ADMIN, MARK, namesOf } from "./config.js";

const NO_PERM = "この操作には「管理者」権限が必要です。";
const MANAGE_ROLES = 1n << 28n;
const enc = (bits) => bits.toString(36);
const dec = (s) => [...String(s ?? "")].reduce((a, c) => a * 36n + BigInt(parseInt(c, 36) || 0), 0n);
const roleName = (r, gid) => (r.id === gid ? "@everyone" : `<@&${r.id}>`);

// once(lib/memo.js)を渡すと、/secure panel の一覧の「botの権限」(check.js)と同じ取得を共有する
async function loadGuild(env, gid, once = direct) {
  const [gr, mr] = await Promise.all([once(getJson, env, `/guilds/${gid}`), once(getJson, env, `/guilds/${gid}/members/${env.DISCORD_APP_ID}`)]);
  if (!gr.ok) return { error: gr.status };
  const guild = gr.data;
  const mine = mr.ok ? mr.data.roles : [];
  const pos = new Map(guild.roles.map((r) => [r.id, r.position]));
  return { guild, top: Math.max(0, ...mine.map((id) => pos.get(id) ?? 0)) };
}

// /secure panel の一覧に出す1行
export async function permscanSummary(env, gid, once = direct) {
  const [cfg, g] = await Promise.all([loadPc(env, gid), loadGuild(env, gid, once)]);
  if (g.error) return { ready: true, text: `⚠️ スキャンできませんでした(${g.error})` };
  const hits = scan(g.guild, cfg).filter((x) => !x.excluded);
  if (!hits.length) return { ready: true, text: "✅ 高度な権限を持つロールはありません(対象外を除く)" };
  const n = (lv) => hits.filter((x) => x.level === lv).length;
  const ev = hits.some((x) => x.role.id === gid) ? " / ⚠️ @everyone が持っています" : "";
  return { ready: true, text: `⚠️ 高度な権限を持つロール: 🔴${n("danger")} 🟠${n("warn")}${ev}` };
}

// ---------- パネルの見た目 ----------
// sel: 選んだロール / bits: 外す権限 / undo: { rid, bits }(直前に外した権限。元に戻すボタン用) / me: 操作した人のロール
export async function permscanPanel(env, gid, note = "", { sel = null, bits = null, undo = null, me = [] } = {}) {
  const [cfg, g] = await Promise.all([loadPc(env, gid), loadGuild(env, gid)]);
  if (g.error) return { content: `⚠️ ロール一覧を取得できませんでした(${g.error})。`, embeds: [], components: [] };
  const { guild, top } = g;
  const items = scan(guild, cfg);
  const canEdit = (r) => r.position < top || r.id === gid; // botより下のロール(@everyone は常に下)
  const hits = items.filter((x) => !x.excluded);

  const lines = items.map((x) => {
    const self = x.role.tags?.bot_id === env.DISCORD_APP_ID;
    const tag =
      x.excluded === "bot" ? ` 🤖 ${self ? "このbot自身" : "botロール"}(対象外)` : x.excluded === "exempt" ? " 🛟 対象外" : self ? " 🤖 このbot自身(外せない)" : !canEdit(x.role) ? " 🔒 botより上(外せない)" : "";
    const names = x.perms & ADMIN ? "**管理者**(すべての権限)" : x.found.map((d) => d.name).join("・");
    const ev = x.role.id === gid ? " ⚠️ **全員が持っています**" : "";
    return `${x.excluded ? "▫️" : MARK[x.level]} ${roleName(x.role, gid)} — ${names}${ev}${tag}`;
  });
  let desc = [
    hits.length ? `**警告:** 🔴 ${hits.filter((x) => x.level === "danger").length} / 🟠 ${hits.filter((x) => x.level === "warn").length}(対象外 ${items.length - hits.length})` : "✅ 対象のロールに、高度な権限はありません。",
    "",
    ...(lines.length ? lines : ["高度な権限を持つロールはありません。"]),
  ].join("\n");
  if (desc.length > 3900) desc = `${desc.slice(0, 3900)}\n…(多すぎるため省略)`;

  const embeds = [
    {
      title: "🔍 権限スキャン",
      description: desc,
      color: hits.some((x) => x.level === "danger") ? 0xed4245 : hits.length ? 0xf0b232 : 0x57f287,
      footer: { text: "🔴 乗っ取り・荒らしに直結する権限 / 🟠 悪用されると被害が大きい権限。本当に必要な人だけに付けましょう。" },
    },
  ];

  // 選んだロールの確認
  const target = sel && guild.roles.find((r) => r.id === sel);
  const selItem = target && items.find((x) => x.role.id === sel);
  if (target && selItem) {
    const chosen = bits ?? selItem.found.reduce((a, d) => a | d.bit, 0n);
    const left = BigInt(target.permissions) & ~chosen;
    const warn = [];
    if (me.includes(sel) && chosen & (ADMIN | MANAGE_ROLES)) warn.push("⚠️ **あなたもこのロールを持っています。** ほかに管理者権限がないと、このパネルを使えなくなります。");
    if (chosen & ADMIN && left !== 0n && namesOf(left).length) warn.push("※ 管理者を外しても、個別に付いている高度な権限は残ります(下のメニューで一緒に選べます)。");
    embeds.push({
      title: `🗑️ ${target.id === gid ? "@everyone" : target.name} から外す権限`,
      description: [
        `**外す:** ${namesOf(chosen).join("・") || "なし"}`,
        `**外したあとに残る高度な権限:** ${namesOf(left).join("・") || "なし"}`,
        ...warn,
        "「🗑️ 権限を外す」を押すと、すぐに反映されます(直後なら「↩️ 元に戻す」で戻せます)。",
      ].join("\n"),
      color: 0xed4245,
    });
  }
  embeds.push(...noteEmbed(note));

  const options = items
    .filter((x) => !x.excluded && canEdit(x.role))
    .slice(0, 25)
    .map((x) => ({
      label: (x.role.id === gid ? "@everyone" : x.role.name).slice(0, 100),
      value: x.role.id,
      emoji: { name: MARK[x.level] },
      description: (x.perms & ADMIN ? "管理者" : x.found.map((d) => d.name).join("・")).slice(0, 100),
      default: x.role.id === sel,
    }));
  const button = (custom_id, label, style = 2, disabled = false) => ({ type: 2, style, custom_id, label, disabled });
  const chosen = selItem ? (bits ?? selItem.found.reduce((a, d) => a | d.bit, 0n)) : 0n;
  return {
    embeds,
    components: [
      ...(options.length ? [{ type: 1, components: [{ type: 3, custom_id: "permscan_p:role", placeholder: "🗑️ 権限を外すロールを選ぶ", options }] }] : []),
      ...(selItem
        ? [
            {
              type: 1,
              components: [
                {
                  type: 3,
                  custom_id: `permscan_p:bits:${sel}`,
                  placeholder: "外す権限",
                  min_values: 1,
                  max_values: selItem.found.length,
                  options: selItem.found.map((d) => ({ label: d.name, value: enc(d.bit), emoji: { name: MARK[d.level] }, default: (chosen & d.bit) === d.bit })),
                },
              ],
            },
          ]
        : []),
      {
        type: 1,
        components: [
          {
            type: 6,
            custom_id: "permscan_p:exempt",
            placeholder: "🛟 対象外にするロール(信頼できる運営など。最大10)",
            min_values: 0,
            max_values: 10,
            ...(cfg.exempt.length ? { default_values: cfg.exempt.map((id) => ({ id, type: "role" })) } : {}),
          },
        ],
      },
      {
        type: 1,
        components: [
          ...(selItem ? [button(`permscan_p:strip:${sel}:${enc(chosen)}`, "🗑️ 権限を外す", 4, !chosen)] : []),
          ...(undo ? [button(`permscan_p:undo:${undo.rid}:${enc(undo.bits)}`, "↩️ 元に戻す", 1)] : []),
          button("permscan_p:bots", `🤖 Botロール: ${cfg.excludeBots ? "除外" : "対象"}`, cfg.excludeBots ? 1 : 2),
          button("permscan_p:scan", "🔄 再スキャン"),
          button("sc:home", "← 一覧に戻る"),
        ],
      },
    ],
    allowed_mentions: { parse: [] },
  };
}

// ---------- 操作 ----------
// ロールの権限を書き換える(外す: remove=true / 戻す: false)。結果の文を返す
async function changeRole(env, gid, rid, bits, remove, who) {
  const rr = await dc(env, `/guilds/${gid}/roles`);
  if (!rr.ok) return { note: `⚠️ ロール一覧を取得できませんでした(${rr.status})。` };
  const role = (await rr.json()).find((r) => r.id === rid);
  if (!role) return { note: "⚠️ そのロールは見つかりませんでした(削除された可能性)。" };
  const cur = BigInt(role.permissions);
  const changed = remove ? cur & bits : bits & ~cur;
  if (!changed) return { note: remove ? "そのロールには、もうその権限はありません。" : "すでに元に戻っています。" };
  const next = remove ? cur & ~bits : cur | bits;
  const label = rid === gid ? "@everyone" : `<@&${rid}>`;
  const r = await dc(env, `/guilds/${gid}/roles/${rid}`, {
    method: "PATCH",
    headers: { "X-Audit-Log-Reason": encodeURIComponent(`/secure panel(権限スキャン): 権限を${remove ? "外す" : "戻す"} (${who})`) },
    body: JSON.stringify({ permissions: String(next) }),
  });
  if (!r.ok) {
    return {
      note: `⚠️ ${label} の権限を変えられませんでした(${r.status})。botの「ロールの管理」権限と、botのロールがそのロールより上にあるか確認してください。${remove ? "" : "botが持っていない権限(管理者など)は付けられないので、サーバー設定から戻してください。"}`,
    };
  }
  const names = namesOf(changed).join("・");
  await secureLog(env, gid, {
    title: remove ? "🔍 権限スキャン: 権限を外しました" : "🔍 権限スキャン: 権限を元に戻しました",
    description: `${label}: ${names}\n操作: ${who}`,
    color: remove ? 0xf0b232 : 0x5865f2,
  });
  return { note: remove ? `✅ ${label} から ${names} を外しました。` : `✅ ${label} に ${names} を戻しました。`, changed };
}

export async function handlePanel(i, env, ctx) {
  if (!isAdmin(i)) return reply(NO_PERM);
  const gid = i.guild_id;
  const id = i.data.custom_id ?? "";
  const v = i.data.values ?? [];
  const me = i.member.roles ?? [];
  const who = i.member.user.username;
  const update = async (note = "", opts = {}) => json({ type: 7, data: await permscanPanel(env, gid, note, { me, ...opts }) });

  if (id === "permscan_p:role") return update("", { sel: v[0] });
  if (id.startsWith("permscan_p:bits:")) {
    const sel = id.split(":")[2];
    return update("", { sel, bits: v.reduce((a, x) => a | dec(x), 0n) });
  }
  if (id === "permscan_p:scan") return update();
  if (id === "permscan_p:bots") {
    const cfg = await loadPc(env, gid);
    await savePc(env, gid, { ...cfg, excludeBots: !cfg.excludeBots });
    return update();
  }
  if (id === "permscan_p:exempt") {
    const cfg = await loadPc(env, gid);
    await savePc(env, gid, { ...cfg, exempt: v.slice(0, 10) });
    return update();
  }
  if (id.startsWith("permscan_p:strip:") || id.startsWith("permscan_p:undo:")) {
    const [, kind, rid, b36] = id.split(":");
    const remove = kind === "strip";
    const bits = dec(b36) & DANGER_ALL; // 高度な権限以外は触らない
    // ロールの取得・変更・ログで時間がかかるので、先に「変更なし」で応答する
    ctx.waitUntil(
      (async () => {
        const res = await changeRole(env, gid, rid, bits, remove, who).catch((e) => ({ note: `⚠️ ${e.message}` }));
        const undo = remove && res.changed ? { rid, bits: res.changed } : null;
        await editOriginal(i, await permscanPanel(env, gid, res.note, { me, undo, sel: remove && !res.changed ? rid : null }));
      })()
    );
    return json({ type: 6 });
  }
  return reply("未対応の操作です。");
}

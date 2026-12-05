// /permsim カテゴリ: 特定のロール・メンバーから、チャンネルがどう見えるかをシミュレーションする(設定は変えない、読むだけ)
//   /permsim role role:@ロール [channel]      @everyone + そのロールだけを持つメンバーとして計算
//   /permsim member member:@メンバー [channel] 実際に持っているロール・個別の上書き・管理者権限・オーナーをすべて反映
// channel を省略するとサーバー全体の一覧(カテゴリ別・ページ送り)、指定するとそのチャンネルでできる操作の詳細を埋め込みで表示する
// 状態は持たない: ボタン・メニューの custom_id に「対象の種類・ID・ページ」を入れて、押されるたびに最新の権限で計算し直す
import { dc } from "../../lib/discord.js";
import { json, reply } from "../../lib/interactions.js";
import { allowed } from "../channelrole/core.js";
import { ALL, applicableOverwrites, basePerms, channelPerms, CH_TYPES, DOT, extrasOf, has, isVoice, itemGroups, LEGEND, P, SHORT, statusOf } from "./core.js";

export { command } from "./command.js";

export const prefix = "ps:";
// custom_id:
//   ps:o:<r|m>:<対象ID>:<ページ>  一覧のページ(「一覧に戻る」も同じ)
//   ps:d:<r|m>:<対象ID>           チャンネルを選んで詳細(チャンネルセレクト)
//   ps:n                          ページ番号の表示用(押せない)

const COLOR = 0x5865f2;
const FIELD_MAX = 1000; // 埋め込みのフィールド1つは1024文字まで
const PAGE_MAX = 3800; // 1ページ(埋め込み1つ)の一覧部分の文字数の目安。埋め込みは合計6000文字まで
const PAGE_FIELDS = 12;
const NO_PERM = "この操作には、「チャンネルの管理」と「ロールの管理」の両方(または管理者権限)が必要です。";

const fail = (message) => ({ error: message });

// ---------- データの取得 ----------
// ロール一覧・チャンネル一覧と、対象(ロールID一覧・メンバーID・サーバー全体の権限)をまとめて返す
async function load(env, gid, kind, tid) {
  const [rr, cr] = await Promise.all([dc(env, `/guilds/${gid}/roles`), dc(env, `/guilds/${gid}/channels`)]);
  if (!rr.ok || !cr.ok) return fail(`サーバーの情報を取得できませんでした(${rr.ok ? cr.status : rr.status})。`);
  const roles = await rr.json();
  const channels = await cr.json();

  if (kind === "r") {
    const role = roles.find((r) => r.id === tid);
    if (!role) return fail("ロールが見つかりませんでした(削除された可能性があります)。");
    const roleIds = role.id === gid ? [] : [role.id];
    const label = role.id === gid ? "@everyone" : `<@&${role.id}>`;
    return {
      roles,
      channels,
      roleIds,
      memberId: null,
      base: basePerms(roles, gid, roleIds),
      who: `${label}${role.id === gid ? "(どのロールも持たないメンバー)" : "(@everyone + このロールだけを持つメンバーとして計算)"}`,
      special: role.managed ? "※ botや連携サービス用のロールです。" : "",
    };
  }

  const [mr, gr] = await Promise.all([dc(env, `/guilds/${gid}/members/${tid}`), dc(env, `/guilds/${gid}`)]);
  if (!mr.ok) return fail(mr.status === 404 ? "そのメンバーはこのサーバーにいません。" : `メンバーを取得できませんでした(${mr.status})。`);
  const member = await mr.json();
  const owner = gr.ok && (await gr.json()).owner_id === tid;
  const roleIds = member.roles ?? [];
  const base = basePerms(roles, gid, roleIds, owner);
  return {
    roles,
    channels,
    roleIds,
    memberId: tid,
    base,
    who: `<@${tid}>(ロール ${roleIds.length}個${roleIds.length ? `: ${roleIds.slice(0, 10).map((id) => `<@&${id}>`).join(" ")}${roleIds.length > 10 ? " …" : ""}` : ""})`,
    special: owner ? "👑 サーバーのオーナーなので、すべてのチャンネルですべての操作ができます。" : "",
  };
}

const adminNote = (t) => t.special || (t.base === ALL ? "⚡ 管理者権限を持っているので、すべてのチャンネルですべての操作ができます。" : "");

// ---------- 一覧 ----------
// カテゴリごとに、Discordの並び順(テキスト系 → ボイス系、position順)で並べる
const byPosition = (a, b) => Number(isVoice(a.type)) - Number(isVoice(b.type)) || a.position - b.position || (BigInt(a.id) < BigInt(b.id) ? -1 : 1);

function overviewFields(gid, t) {
  const listed = t.channels.filter((c) => c.type !== 4 && CH_TYPES.includes(c.type));
  const cats = t.channels.filter((c) => c.type === 4).sort((a, b) => a.position - b.position);
  const groups = [
    { name: "カテゴリなし", chans: listed.filter((c) => !c.parent_id) },
    ...cats.map((c) => ({ name: c.name, chans: listed.filter((x) => x.parent_id === c.id) })),
  ].filter((g) => g.chans.length);

  const count = { green: 0, yellow: 0, red: 0 };
  const fields = [];
  for (const g of groups) {
    const lines = g.chans.sort(byPosition).map((ch) => {
      const p = channelPerms(t.base, ch, gid, t.roleIds, t.memberId);
      const s = statusOf(p, ch.type);
      count[s]++;
      const extra = s === "red" ? "" : extrasOf(p, ch.type);
      return `${DOT[s]} <#${ch.id}>${extra ? ` ${extra}` : ""}`;
    });
    // 1フィールドに収まらないカテゴリは分ける
    let buf = [];
    let first = true;
    const flush = () => {
      if (!buf.length) return;
      fields.push({ name: `📁 ${g.name}${first ? "" : "(続き)"}`.slice(0, 250), value: buf.join("\n") });
      buf = [];
      first = false;
    };
    for (const l of lines) {
      if (buf.join("\n").length + l.length + 1 > FIELD_MAX) flush();
      buf.push(l);
    }
    flush();
  }
  return { fields, count, total: count.green + count.yellow + count.red };
}

// フィールドをページに分ける(押されるたびに同じ手順で作り直すので、ページ番号だけで再現できる)
function paginate(fields) {
  const pages = [];
  let cur = [];
  let size = 0;
  for (const f of fields) {
    const len = f.name.length + f.value.length;
    if (cur.length && (cur.length >= PAGE_FIELDS || size + len > PAGE_MAX)) {
      pages.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(f);
    size += len;
  }
  if (cur.length || !pages.length) pages.push(cur);
  return pages;
}

function detailSelect(kind, tid) {
  return { type: 1, components: [{ type: 8, custom_id: `ps:d:${kind}:${tid}`, placeholder: "チャンネルを選んで、できる操作を詳しく見る", channel_types: CH_TYPES }] };
}

function overview(gid, kind, tid, t, page) {
  const { fields, count, total } = overviewFields(gid, t);
  const pages = paginate(fields);
  const p = Math.min(Math.max(page, 0), pages.length - 1);
  const desc = [
    `**対象:** ${t.who}`,
    adminNote(t),
    `${DOT.green} ${count.green}　${DOT.yellow} ${count.yellow}　${DOT.red} ${count.red}　(全${total}チャンネル)`,
    "",
    LEGEND,
  ].filter((x, n) => x || n === 3);
  const components = [detailSelect(kind, tid)];
  if (pages.length > 1) {
    components.push({
      type: 1,
      components: [
        { type: 2, style: 2, custom_id: `ps:o:${kind}:${tid}:${p - 1}`, label: "◀ 前へ", disabled: p === 0 },
        { type: 2, style: 2, custom_id: "ps:n", label: `${p + 1} / ${pages.length}`, disabled: true },
        { type: 2, style: 2, custom_id: `ps:o:${kind}:${tid}:${p + 1}`, label: "次へ ▶", disabled: p === pages.length - 1 },
      ],
    });
  }
  return {
    embeds: [
      {
        title: "👁️ 権限シミュレーション — チャンネル一覧",
        description: desc.join("\n"),
        color: COLOR,
        fields: pages[p].length ? pages[p] : [{ name: "チャンネル", value: "(表示できるチャンネルがありません)" }],
        footer: { text: "チャンネルを選ぶと詳細を表示します。タイムアウト中などの一時的な状態は考慮しません。" },
      },
    ],
    components,
  };
}

// ---------- 詳細 ----------
const STATUS_TEXT = {
  green: (v) => (v ? "接続して発言できます" : "見られて、送信できます"),
  yellow: (v) => (v ? "見られますが、接続または発言ができません" : "見られますが、送信はできません"),
  red: () => "このチャンネルは見えません",
};

// この対象に効いている上書きを「@ロール: ✅送信 ❌添付」の形で説明する
function overwriteLines(gid, ch, t) {
  return applicableOverwrites(ch, gid, t.roleIds, t.memberId).flatMap((o) => {
    const a = BigInt(o.allow);
    const d = BigInt(o.deny);
    const parts = [...SHORT.filter(([bit]) => has(a, bit)).map(([, s]) => `✅${s}`), ...SHORT.filter(([bit]) => has(d, bit)).map(([, s]) => `❌${s}`)];
    if (!parts.length) return [];
    const who = o.id === gid ? "@everyone" : o.type === 0 ? `<@&${o.id}>` : `<@${o.id}>(個別)`;
    return [`${who}: ${parts.join(" ")}`];
  });
}

function detail(gid, kind, tid, t, chId) {
  const ch = t.channels.find((c) => c.id === chId);
  if (!ch) return fail("チャンネルが見つかりませんでした(スレッドは対象外です)。");
  const p = channelPerms(t.base, ch, gid, t.roleIds, t.memberId);
  const s = ch.type === 4 ? (has(p, P.VIEW) ? "green" : "red") : statusOf(p, ch.type);
  const parent = ch.parent_id && t.channels.find((c) => c.id === ch.parent_id);

  const fields = itemGroups(ch.type).map((g) => ({
    name: g.name,
    value: g.items.map(([bit, label]) => `${has(p, bit) ? "✅" : "❌"} ${label}`).join("\n"),
    inline: true,
  }));
  const ows = overwriteLines(gid, ch, t);
  let owText = ows.length ? ows.join("\n") : "なし(サーバー全体のロールの権限がそのまま使われます)";
  if (owText.length > 1024) owText = `${owText.slice(0, 1000)}\n…(省略)`;
  fields.push({ name: "🔧 このチャンネルで効いている上書き", value: owText });

  const desc = [
    `**対象:** ${t.who}`,
    `**チャンネル:** <#${ch.id}>${parent ? `(📁 ${parent.name})` : ""}`,
    "",
    `${DOT[s]} **${ch.type === 4 ? (s === "green" ? "このカテゴリは見えます" : "このカテゴリは見えません") : STATUS_TEXT[s](isVoice(ch.type))}**`,
    adminNote(t),
    ch.type === 4 ? "※ カテゴリ内の各チャンネルは、それぞれの上書きで決まります。" : "",
  ].filter((x, n) => x || n === 2);

  return {
    embeds: [
      {
        title: `👁️ 権限シミュレーション — ${ch.type === 4 ? "📁 " : "#"}${ch.name}`.slice(0, 256),
        description: desc.join("\n"),
        color: s === "green" ? 0x57f287 : s === "yellow" ? 0xfee75c : 0xed4245,
        fields,
        footer: { text: "上書きは @everyone → ロール → メンバー個別 の順に適用され、ロール同士では許可が優先されます。" },
      },
    ],
    components: [
      detailSelect(kind, tid),
      { type: 1, components: [{ type: 2, style: 2, custom_id: `ps:o:${kind}:${tid}:0`, label: "← 一覧に戻る" }] },
    ],
  };
}

// 画面を作る。view は { page } か { channel }
async function render(env, gid, kind, tid, view) {
  const t = await load(env, gid, kind, tid);
  if (t.error) return t;
  return view.channel ? detail(gid, kind, tid, t, view.channel) : overview(gid, kind, tid, t, view.page ?? 0);
}

const out = (type, data) => json({ type, data: { ...data, allowed_mentions: { parse: [] } } });

// ---------- /permsim role | member ----------
export async function handleCommand(i, env) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  if (!allowed(i)) return reply(`このコマンドには、「チャンネルの管理」と「ロールの管理」の両方(または管理者権限)が必要です。`);
  const sub = i.data.options?.[0];
  if (sub?.name !== "role" && sub?.name !== "member") return reply("未対応のコマンドです。");
  const opt = Object.fromEntries((sub.options ?? []).map((o) => [o.name, o.value]));
  const kind = sub.name === "role" ? "r" : "m";
  const res = await render(env, i.guild_id, kind, opt.role ?? opt.member, opt.channel ? { channel: opt.channel } : { page: 0 });
  if (res.error) return reply(res.error);
  return out(4, { ...res, flags: 64 });
}

// ---------- ボタン・メニュー ----------
export async function handleComponent(i, env) {
  if (!i.guild_id || !allowed(i)) return reply(NO_PERM);
  const [, act, kind, tid, page] = i.data.custom_id.split(":");
  if (!["r", "m"].includes(kind) || !/^\d+$/.test(tid ?? "")) return reply("未対応の操作です。");
  let view;
  if (act === "o") view = { page: Number(page) || 0 };
  else if (act === "d" && i.data.values?.[0]) view = { channel: i.data.values[0] };
  else return reply("未対応の操作です。");
  const res = await render(env, i.guild_id, kind, tid, view);
  if (res.error) return reply(res.error);
  return out(7, res);
}

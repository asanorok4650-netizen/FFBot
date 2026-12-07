// /permsim カテゴリ: 特定のロール・メンバーから、チャンネルがどう見えるかをシミュレーションし、そのままテンプレートで権限も変えられるパネル
//   /permsim target:@ロールまたは@メンバー [channel]
//     ロール   … @everyone + そのロールだけを持つメンバーとして計算
//     メンバー … 実際に持っているロール・個別の上書き・管理者権限・オーナーをすべて反映
// channel を省略するとサーバー全体の一覧(カテゴリ別・ページ送り)、指定するとそのチャンネルでできる操作の詳細を埋め込みで表示する
//
// パネルの部品(最大5行):
//   1. 対象のロール・メンバー(切り替えると、表示中の画面のまま計算し直す)
//   2. 詳細を見るチャンネル
//   3. テンプレートの適用先(チャンネル・カテゴリを複数)
//   4. テンプレート(allow / read-only / deny / reset。/channelrole と同じ中身)
//   5. 適用ボタン + ページ送り(詳細では「一覧に戻る」)
// テンプレートの適用先は、選択中の対象(ロールなら上書き type 0、メンバーなら type 1)に設定する。
// カテゴリを選ぶと、Discordのアプリでカテゴリを編集したときと同じく、カテゴリと「同期中」のチャンネルにも反映する
//
// 対象と表示中の画面は custom_id に入れる。適用先・テンプレートの選択だけは /channelrole のダッシュボードと同じ表(cr_sessions)にメッセージIDで保存する
import { dc, editOriginal } from "../../lib/discord.js";
import { json, reply } from "../../lib/interactions.js";
import { allowed, applyMode, LABEL, MEANING, MODE_OPTIONS } from "../channelrole/core.js";
import { getSession, patchSession } from "../channelrole/store.js";
import { ALL, applicableOverwrites, basePerms, channelPerms, CH_TYPES, DOT, extrasOf, has, isVoice, itemGroups, LEGEND, P, SHORT, statusOf } from "./core.js";

export { command } from "./command.js";

export const prefix = "ps:";
// custom_id は ps:<操作>:<r|m>:<対象ID>:<画面>。画面は p<ページ>(一覧) か c<チャンネルID>(詳細)
//   o  画面を移る(ページ送り・一覧に戻る)      d  詳細を見るチャンネルを選ぶ
//   t  対象のロール・メンバーを切り替える      ac テンプレートの適用先を選ぶ
//   tp テンプレートを選ぶ                      ap 適用する
//   ps:n はページ番号の表示用(押せない)

const COLOR = 0x5865f2;
const FIELD_MAX = 1000; // 埋め込みのフィールド1つは1024文字まで
const PAGE_MAX = 3200; // 1ページの一覧部分の文字数の目安。埋め込みは結果の表示も含めて合計6000文字まで
const PAGE_FIELDS = 12;
const NOTE_MAX = 1000;
const MAX_APPLY_SELECT = 10; // 適用先として選べる数
const MAX_APPLY = 15; // 同期中のチャンネルも含めて、一度に設定する数(Workerの外部呼び出し上限に収めるため)
const NO_PERM = "この操作には、「チャンネルの管理」と「ロールの管理」の両方(または管理者権限)が必要です。";

const fail = (message) => ({ error: message });

// 画面の文字列 <-> { page } / { channel }。古い形式(数字だけ)はページとして読む
const viewOf = (s = "") => (/^c\d+$/.test(s) ? { channel: s.slice(1) } : { page: Number(s.replace(/^p/, "")) || 0 });
const viewStr = (v) => (v.channel ? `c${v.channel}` : `p${v.page ?? 0}`);

// ---------- データの取得 ----------
// ロール一覧・チャンネル一覧と、対象(ロールID一覧・メンバーID・サーバー全体の権限)をまとめて返す
// サーバー情報(GET /guilds/{id})にロール一覧とオーナーIDが両方入っているので、ロール一覧を別に取らない
async function load(env, gid, kind, tid) {
  const [gr, cr, mr] = await Promise.all([
    dc(env, `/guilds/${gid}`),
    dc(env, `/guilds/${gid}/channels`),
    kind === "m" ? dc(env, `/guilds/${gid}/members/${tid}`) : null,
  ]);
  if (!gr.ok || !cr.ok) return fail(`サーバーの情報を取得できませんでした(${gr.ok ? cr.status : gr.status})。`);
  const guild = await gr.json();
  const roles = guild.roles ?? [];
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
      label,
      base: basePerms(roles, gid, roleIds),
      who: `${label}${role.id === gid ? "(どのロールも持たないメンバー)" : "(@everyone + このロールだけを持つメンバーとして計算)"}`,
      special: role.managed ? "※ botや連携サービス用のロールです。" : "",
    };
  }

  if (!mr.ok) return fail(mr.status === 404 ? "そのメンバーはこのサーバーにいません。" : `メンバーを取得できませんでした(${mr.status})。`);
  const member = await mr.json();
  const owner = guild.owner_id === tid;
  const roleIds = member.roles ?? [];
  const base = basePerms(roles, gid, roleIds, owner);
  return {
    roles,
    channels,
    roleIds,
    memberId: tid,
    label: `<@${tid}>`,
    base,
    who: `<@${tid}>(ロール ${roleIds.length}個${roleIds.length ? `: ${roleIds.slice(0, 10).map((id) => `<@&${id}>`).join(" ")}${roleIds.length > 10 ? " …" : ""}` : ""})`,
    special: owner ? "👑 サーバーのオーナーなので、すべてのチャンネルですべての操作ができます。" : "",
  };
}

const adminNote = (t) => t.special || (t.base === ALL ? "⚡ 管理者権限を持っているので、すべてのチャンネルですべての操作ができます。" : "");

// ---------- パネルの部品 ----------
const ready = (st) => Boolean(st.mode && st.channels.length);

// 1〜4行目(対象・詳細・適用先・テンプレート)
function menus(kind, tid, v, st) {
  const vs = viewStr(v);
  return [
    {
      type: 1,
      components: [
        { type: 7, custom_id: `ps:t:${kind}:${tid}:${vs}`, placeholder: "対象のロール・メンバーを切り替え", default_values: [{ id: tid, type: kind === "r" ? "role" : "user" }] },
      ],
    },
    {
      type: 1,
      components: [{ type: 8, custom_id: `ps:d:${kind}:${tid}:${vs}`, placeholder: "🔍 チャンネルを選んで、できる操作を詳しく見る", channel_types: CH_TYPES }],
    },
    {
      type: 1,
      components: [
        {
          type: 8,
          custom_id: `ps:ac:${kind}:${tid}:${vs}`,
          placeholder: `🧩 テンプレートの適用先(チャンネル・カテゴリ、最大${MAX_APPLY_SELECT})`,
          min_values: 0,
          max_values: MAX_APPLY_SELECT,
          channel_types: CH_TYPES,
          ...(st.channels.length ? { default_values: st.channels.map((id) => ({ id, type: "channel" })) } : {}),
        },
      ],
    },
    {
      type: 1,
      components: [
        {
          type: 3,
          custom_id: `ps:tp:${kind}:${tid}:${vs}`,
          placeholder: "🧩 テンプレートを選択",
          options: MODE_OPTIONS.map((o) => ({ ...o, default: o.value === st.mode })),
        },
      ],
    },
  ];
}

const applyButton = (kind, tid, v, st) => ({
  type: 2,
  style: 3,
  custom_id: `ps:ap:${kind}:${tid}:${viewStr(v)}`,
  label: st.channels.length ? `適用(${st.channels.length}件)` : "適用",
  disabled: !ready(st),
});

// 対象の表示(@everyone / ロール / メンバー)
const whoOf = (gid, kind, tid) => (kind === "r" ? (tid === gid ? "@everyone" : `<@&${tid}>`) : `<@${tid}>`);

// 選択中のテンプレートの内容(埋め込みのフィールド)。t は { label } だけあればよい
const TEMPLATE_FIELD = "🧩 テンプレートの適用";
function templateField(t, st) {
  const lines = [
    `適用先: ${st.channels.length ? st.channels.map((c) => `<#${c}>`).join(" ") : "(未選択)"}`,
    `テンプレート: ${st.mode ? `**${LABEL[st.mode]}** — ${MEANING[st.mode]}` : "(未選択)"}`,
  ];
  if (ready(st)) lines.push(`→ 「適用」で ${t.label} に設定します(カテゴリは、同期中のチャンネルにも反映)。`);
  return { name: TEMPLATE_FIELD, value: lines.join("\n").slice(0, 1024) };
}

// 適用結果などの注意書き(2つ目の埋め込み)
const noteEmbed = (note) =>
  note ? [{ description: note.length > NOTE_MAX ? `${note.slice(0, NOTE_MAX - 20)}\n…(長いので省略)` : note, color: note.includes("❌") || note.startsWith("⚠️") ? 0xed4245 : 0x57f287 }] : [];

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

function overview(gid, kind, tid, t, v, st, note) {
  const { fields, count, total } = overviewFields(gid, t);
  const pages = paginate(fields);
  const p = Math.min(Math.max(v.page ?? 0, 0), pages.length - 1);
  const desc = [
    `**対象:** ${t.who}`,
    adminNote(t),
    `${DOT.green} ${count.green}　${DOT.yellow} ${count.yellow}　${DOT.red} ${count.red}　(全${total}チャンネル)`,
    "",
    LEGEND,
  ].filter((x, n) => x || n === 3);
  const row5 = [applyButton(kind, tid, { page: p }, st)];
  if (pages.length > 1) {
    row5.push(
      { type: 2, style: 2, custom_id: `ps:o:${kind}:${tid}:p${p - 1}`, label: "◀", disabled: p === 0 },
      { type: 2, style: 2, custom_id: "ps:n", label: `${p + 1} / ${pages.length}`, disabled: true },
      { type: 2, style: 2, custom_id: `ps:o:${kind}:${tid}:p${p + 1}`, label: "▶", disabled: p === pages.length - 1 }
    );
  }
  return {
    embeds: [
      {
        title: "👁️ 権限シミュレーション — チャンネル一覧",
        description: desc.join("\n"),
        color: COLOR,
        fields: [...(pages[p].length ? pages[p] : [{ name: "チャンネル", value: "(表示できるチャンネルがありません)" }]), templateField(t, st)],
        footer: { text: "🔍でチャンネルを選ぶと詳細を表示します。タイムアウト中などの一時的な状態は考慮しません。" },
      },
      ...noteEmbed(note),
    ],
    components: [...menus(kind, tid, { page: p }, st), { type: 1, components: row5 }],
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

function detail(gid, kind, tid, t, v, st, note) {
  const ch = t.channels.find((c) => c.id === v.channel);
  if (!ch) return overview(gid, kind, tid, t, { page: 0 }, st, note || "⚠️ チャンネルが見つかりませんでした(スレッドは対象外です)。");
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
  fields.push({ name: "🔧 このチャンネルで効いている上書き", value: owText }, templateField(t, st));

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
      ...noteEmbed(note),
    ],
    components: [
      ...menus(kind, tid, v, st),
      { type: 1, components: [applyButton(kind, tid, v, st), { type: 2, style: 2, custom_id: `ps:o:${kind}:${tid}:p0`, label: "← 一覧に戻る" }] },
    ],
  };
}

// 画面を作る。v は { page } か { channel }、st はテンプレートの選択 { channels, mode }
async function render(env, gid, kind, tid, v, st, note = "") {
  const t = await load(env, gid, kind, tid);
  if (t.error) return t;
  return v.channel ? detail(gid, kind, tid, t, v, st, note) : overview(gid, kind, tid, t, v, st, note);
}

const out = (type, data) => json({ type, data: { ...data, allowed_mentions: { parse: [] } } });

// 表示中のパネル(i.message)のうち、テンプレートの欄・メニュー・適用ボタンだけを作り直す。形が想定と違えば null(通常どおり作り直す)
function retemplate(i, kind, tid, v, st) {
  const [embed] = i.message?.embeds ?? [];
  const rows = i.message?.components ?? [];
  const n = embed?.fields?.findIndex((f) => f.name === TEMPLATE_FIELD) ?? -1;
  if (n < 0 || rows.length !== 5 || rows[4].components?.[0]?.custom_id?.split(":")[1] !== "ap") return null;
  const fields = [...embed.fields];
  fields[n] = templateField({ label: whoOf(i.guild_id, kind, tid) }, st);
  const last = { type: 1, components: [applyButton(kind, tid, v, st), ...rows[4].components.slice(1)] };
  // 受け取った埋め込みには送信用でない項目(type など)も入っているので、パネルで使う項目だけ送り直す
  const { title, description, color, footer } = embed;
  return { embeds: [{ title, description, color, fields, ...(footer ? { footer: { text: footer.text } } : {}) }], components: [...menus(kind, tid, v, st), last] };
}

// ---------- テンプレートの適用 ----------
// 上書きの組が同じなら「同期中」(Discordのアプリでカテゴリと同期されている状態)
const owKey = (ch) =>
  JSON.stringify(
    (ch.permission_overwrites ?? []).map((o) => [o.id, o.type, String(o.allow), String(o.deny)]).sort((a, b) => (a[0] < b[0] ? -1 : 1))
  );

async function applyTemplate(i, env, kind, tid, st) {
  const gid = i.guild_id;
  if (kind === "m" && tid === i.application_id) return "⚠️ bot自身には適用できません(botがチャンネルを管理できなくなるおそれがあるため)。";
  const r = await dc(env, `/guilds/${gid}/channels`);
  if (!r.ok) return `⚠️ チャンネルを取得できませんでした(${r.status})。`;
  const channels = await r.json();

  // 選んだチャンネル + カテゴリと同期中のチャンネル(重複は除く)
  const targets = [];
  const seen = new Set();
  const add = (ch) => !seen.has(ch.id) && (seen.add(ch.id), targets.push(ch));
  const missing = [];
  const unsynced = [];
  for (const id of st.channels) {
    const ch = channels.find((c) => c.id === id);
    if (!ch) {
      missing.push(id);
      continue;
    }
    add(ch);
    if (ch.type === 4) {
      for (const c of channels.filter((x) => x.parent_id === ch.id)) {
        if (owKey(c) === owKey(ch)) add(c);
        else unsynced.push(c.id);
      }
    }
  }
  if (targets.length > MAX_APPLY) {
    return `⚠️ 同期中のチャンネルを含めると${targets.length}件になり、一度に設定できる${MAX_APPLY}件を超えます。適用先を減らすか、分けて適用してください。`;
  }

  const memo = {};
  const ok = [];
  const ng = [];
  const errors = new Set();
  let botNote = false;
  for (const ch of targets) {
    const res = await applyMode(i, env, ch, tid, st.mode, memo, { type: kind === "m" ? 1 : 0, source: "/permsim" });
    if (res.ok) {
      ok.push(ch.id);
      botNote ||= res.botNote;
    } else {
      ng.push(ch.id);
      errors.add(res.error);
    }
  }
  const who = whoOf(gid, kind, tid);
  const mention = (ids) => ids.map((id) => `<#${id}>`).join(" ");
  return [
    `**適用結果: ${LABEL[st.mode]} → ${who}**`,
    ok.length ? `✅ ${mention(ok)}` : "",
    ng.length ? `❌ ${mention(ng)}` : "",
    ...errors,
    missing.length ? `❌ 見つからなかったチャンネル: ${missing.length}件` : "",
    unsynced.length ? `ℹ️ カテゴリと同期していないため変えなかったチャンネル: ${mention(unsynced.slice(0, 10))}${unsynced.length > 10 ? " …" : ""}` : "",
    botNote ? "※ bot自身がチャンネルを見られなくならないよう、bot用の閲覧許可も付けました。" : "",
    "上の一覧・詳細は適用後の権限で計算し直しています。",
  ]
    .filter(Boolean)
    .join("\n");
}

// ---------- /permsim target [channel] ----------
export async function handleCommand(i, env) {
  if (!i.guild_id) return reply("サーバーの中で使ってください。");
  if (!allowed(i)) return reply(NO_PERM);
  const opt = Object.fromEntries((i.data.options ?? []).map((o) => [o.name, o.value]));
  const tid = opt.target;
  if (!tid) return reply("対象のロールまたはメンバーを指定してください。");
  // メンション可能オプションは、選ばれたものが resolved.roles か resolved.users に入る
  const kind = i.data.resolved?.roles?.[tid] ? "r" : "m";
  const res = await render(env, i.guild_id, kind, tid, opt.channel ? { channel: opt.channel } : { page: 0 }, { channels: [], mode: null });
  if (res.error) return reply(res.error);
  return out(4, { ...res, flags: 64 });
}

// ---------- パネルの操作 ----------
export async function handleComponent(i, env, ctx) {
  if (!i.guild_id || !allowed(i)) return reply(NO_PERM);
  const gid = i.guild_id;
  const mid = i.message?.id;
  let [, act, kind, tid, vs] = i.data.custom_id.split(":");
  if (!["r", "m"].includes(kind) || !/^\d+$/.test(tid ?? "")) return reply("未対応の操作です。");
  let v = viewOf(vs);

  if (act === "ap") {
    const st = await getSession(env, mid);
    if (!ready(st)) {
      const res = await render(env, gid, kind, tid, v, st, "⚠️ 適用先とテンプレートを選んでください。");
      return res.error ? reply(res.error) : out(7, res);
    }
    // 適用は時間がかかるので、先に「変更なし」で応答して、あとからパネルを書き換える
    ctx.waitUntil(
      (async () => {
        let note;
        try {
          note = await applyTemplate(i, env, kind, tid, st);
        } catch (e) {
          console.error(e);
          note = `⚠️ 失敗しました（${e.message}）`;
        }
        const res = await render(env, gid, kind, tid, v, st, note);
        await editOriginal(i, res.error ? { content: res.error, embeds: [], components: [] } : { ...res, allowed_mentions: { parse: [] } });
      })()
    );
    return json({ type: 6 });
  }

  if (act === "o") {
    // ページ送り・一覧に戻る(画面は custom_id のとおり)
  } else if (act === "d" && i.data.values?.[0]) {
    v = { channel: i.data.values[0] };
  } else if (act === "t" && i.data.values?.[0]) {
    tid = i.data.values[0];
    kind = i.data.resolved?.roles?.[tid] ? "r" : "m";
    // 画面(ページ・詳細のチャンネル)はそのまま。チャンネルの並びは対象によらないので、同じページを見比べられる
  } else if (act === "ac" || act === "tp") {
    // 適用先・テンプレートの選択は、権限の計算結果を変えない。Discord APIを呼ばずに、いまのパネルの該当部分だけ書き換える
    await patchSession(env, mid, act === "ac" ? { channels: i.data.values ?? [] } : { mode: i.data.values?.[0] ?? null });
    const local = retemplate(i, kind, tid, v, await getSession(env, mid));
    if (local) return out(7, local);
  } else {
    return reply("未対応の操作です。");
  }
  const res = await render(env, gid, kind, tid, v, await getSession(env, mid));
  if (res.error) return reply(res.error);
  return out(7, res);
}

// FFBot Gateway: Renderで常駐し、Discord Gatewayで受けたイベントをWorkerへ転送するだけのプロセス。
// 判断・保存・メッセージ送信はすべてWorker(+D1)側。ここは「届ける」ことに専念する。
// 例外は荒らし対策(Heat): 全メッセージを Worker に送ると無料枠を使い切るので、Heat の計算だけはここのメモリで行い、ラインを超えたときだけ送る
//
// 起動: node gateway/index.js (リポジトリのルートから)
import http from "node:http";
import { Client, GatewayIntentBits, Options } from "discord.js";
import { BOARDS } from "../features/bump/boards.js"; // bump botのIDはWorker側と共通
import { textOf } from "../lib/discord.js"; // 判定用テキスト(Worker側と同じ)
import { createHeat } from "./heat.js"; // 荒らし対策(Heat)の計算(features/heat/score.js を Worker と共有)
import { createAntinuke } from "./antinuke.js"; // Anti-Nuke の監視(features/antinuke/rules.js を Worker と共有)
import { createJoins } from "./joins.js"; // Join Gate・Anti-Join Raid の判定(features/joingate/rules.js を Worker と共有)
import { guardOf } from "../features/roleguard/rules.js"; // ロール保護の判定(Worker と共有)

const {
  DISCORD_TOKEN,
  WORKER_URL, // 例: https://ffbot.<account>.workers.dev (末尾スラッシュなし)
  GATEWAY_SECRET, // Worker側の GATEWAY_SECRET と同じ値
  ENABLE_MESSAGE_CONTENT, // "1" でMESSAGE_CONTENT特権インテントを要求する(②のbump検知で必要)
  ENABLE_GUILD_MEMBERS, // "1" でGUILD_MEMBERS特権インテントを要求する(/secure panel の認証で、参加時の未認証ロールに必要。Developer PortalでServer Members Intentを有効にしてから)
  PORT = "10000",
} = process.env;

for (const [k, v] of Object.entries({ DISCORD_TOKEN, WORKER_URL, GATEWAY_SECRET })) {
  if (!v) {
    console.error(`環境変数 ${k} が未設定です`);
    process.exit(1);
  }
}

const BOARD_BY_BOT = new Map(BOARDS.map((b) => [b.botId, b]));

// GuildMessageReactions: リアクションロール(/rr)のリアクション検知用(特権インテントではない)
// GuildModeration: Anti-Nuke・ロール保護の監査ログのイベント(GUILD_AUDIT_LOG_ENTRY_CREATE)用(特権インテントではない。botに「監査ログを表示」権限が必要)
const intents = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.GuildMessageReactions, GatewayIntentBits.GuildModeration];
if (ENABLE_MESSAGE_CONTENT === "1") intents.push(GatewayIntentBits.MessageContent);
// GuildMembers: メンバーの参加(GUILD_MEMBER_ADD)の検知用。特権インテントなので、Portalで有効にしないまま要求すると接続できない
const MEMBERS = ENABLE_GUILD_MEMBERS === "1";
if (MEMBERS) intents.push(GatewayIntentBits.GuildMembers);

const client = new Client({
  intents,
  // メッセージ等はキャッシュしない(無料枠のメモリ節約)。必要な情報はrawパケットから直接取る
  makeCache: Options.cacheWithLimits({
    MessageManager: 0,
    PresenceManager: 0,
    ReactionManager: 0,
    GuildMemberManager: 0,
  }),
});

// ---- Workerへの転送(失敗しても再試行。それでも駄目ならWorker側のcronが拾う) ----
// 成功したら true を返す
async function send(event) {
  const delays = [0, 500, 1500];
  for (const wait of delays) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    try {
      const res = await fetch(`${WORKER_URL}/internal/gateway`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${GATEWAY_SECRET}` },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) return true;
      console.error(`Worker応答 ${res.status} (${event.type} ${event.message_id ?? ""})`);
    } catch (e) {
      console.error(`Worker送信失敗 (${event.type} ${event.message_id ?? ""}):`, e.message);
    }
  }
  return false;
}

// ---- 起動・再接続のたびに、取りこぼしの回収をWorkerに頼む ----
// Gatewayが落ちていた間(デプロイ・再起動など)のイベントは届かない。復帰したらWorkerに、全サーバー分のbumpを確認してもらう。
// 起動直後は clientReady と shardReady が続けて来るので、60秒以内の重複は無視する
let lastCatchup = 0;
async function requestCatchup(reason) {
  if (Date.now() - lastCatchup < 60_000) return;
  lastCatchup = Date.now();
  console.log(`取りこぼしの回収をWorkerに依頼します (${reason})`);
  if (!(await send({ type: "READY" }))) console.error("取りこぼしの回収の依頼に失敗しました(Worker側のcronが予備で拾います)");
}

// ---- 転送先の一覧(設定済みのサーバー・通知チャンネル・対象のbot、リアクションロールのメッセージ) ----
// Workerの /internal/targets から取る。まだ取れていない間(null)は絞らず全部転送する(取りこぼさないため)
// 設定を変えたときは、Workerが /refresh を呼んで、すぐに取り直させる(/bump /rr、/secure panel の認証・ハニーポット・Botグループ・ロール保護など)
// bumpだけは、弾く前に(60秒に1回まで)取り直して判定し直す(bump botの成功メッセージは数が少ないので、取り直しても負担にならない)
// 定期の取り直しは、/refresh の合図が届かなかったときの予備なので15分おき(Workerへの呼び出しを減らす。Renderのスリープ防止は、Workerからの /health へのpingが別に行う)
const REFRESH_MS = 15 * 60_000;
const MISS_REFRESH_MS = 60_000;
let targets = null; // { [guildId]: { channelId, botIds } }
let rrMessages = null; // Set<message_id>: リアクションロールを割り当てたメッセージと、受付中の投票
let verifyGuilds = null; // Set<guild_id>: 参加時に未認証ロールを付けるサーバー(/secure panel の認証)
let honeypotChannels = null; // Set<channel_id>: ハニーポットのチャンネル(/secure panel のハニーポット)
let botgroupGuilds = null; // Set<guild_id>: botにBotロールを自動で付けるサーバー(/secure panel のBotグループ)
let heatGuilds = null; // { [guild_id]: 判定用の設定 }: 荒らし対策(Heat)がオンのサーバー(/secure panel の荒らし対策)
let antinukeGuilds = null; // { [guild_id]: { t: 信頼するユーザー, k: { 種類: 件数 }, w: 秒 } }: Anti-Nuke がオンのサーバー
let joinGuilds = null; // { [guild_id]: { g?: Join Gate の設定, r?: Anti-Join Raid の設定 } }: どちらかがオンのサーバー
let roleguardGuilds = null; // { [guild_id]: { r: 保護するロール, a: 管理者権限のロールも保護するか } }: ロール保護がオンのサーバー
let lastRefresh = 0;
let refreshing = null;
let warnedContent = false;

function refreshTargets() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      const res = await fetch(`${WORKER_URL}/internal/targets`, {
        headers: { authorization: `Bearer ${GATEWAY_SECRET}` },
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const body = await res.json();
        targets = body.bump ?? {};
        rrMessages = new Set(body.rr?.messageIds ?? []);
        verifyGuilds = new Set(body.verify?.guildIds ?? []);
        honeypotChannels = new Set(body.honeypot?.channelIds ?? []);
        botgroupGuilds = new Set(body.botgroup?.guildIds ?? []);
        heatGuilds = body.heat?.guilds ?? {};
        antinukeGuilds = body.antinuke?.guilds ?? {};
        joinGuilds = body.joingate?.guilds ?? {};
        roleguardGuilds = body.roleguard?.guilds ?? {};
        if (Object.keys(heatGuilds).length && ENABLE_MESSAGE_CONTENT !== "1" && !warnedContent) {
          warnedContent = true;
          console.warn("荒らし対策(Heat)がオンのサーバーがありますが、ENABLE_MESSAGE_CONTENT=1 ではないため、本文を見る判定(同じ内容・広告・リンク・ブラックリスト)が働きません");
        }
      } else console.error(`targets応答 ${res.status}`);
    } catch (e) {
      console.error("targets取得失敗:", e.message);
    } finally {
      lastRefresh = Date.now();
      refreshing = null;
    }
  })();
  return refreshing;
}

const isTarget = (d) => {
  const t = targets?.[d.guild_id];
  return Boolean(t) && t.channelId === d.channel_id && t.botIds.includes(d.author.id);
};

// 同じメッセージを何度も転送しない(CREATEのあとのUPDATEなど)。Worker側の二重処理防止(D1)とは別の、リクエスト節約用
const DEDUPE_MS = 10 * 60_000;
const forwarded = new Map(); // message_id(Botグループは bot:<サーバー>:<bot>)→ 有効期限(ms)

// ---- ① 掲示板botのbump結果だけ転送する ----
// rawパケットを使うので、キャッシュやパーシャルの扱いに左右されない
client.on("raw", async (p) => {
  if (p.t !== "MESSAGE_CREATE" && p.t !== "MESSAGE_UPDATE") return;
  const d = p.d;
  const board = BOARD_BY_BOT.get(d?.author?.id);
  if (!d?.guild_id || !board) return;

  // 「考え中」などの途中経過や、クールダウン・エラーの返事は、キーワードを含まないので転送しない
  if (!textOf(d).includes(board.keyword)) return;

  // 設定済みのサーバー・チャンネル以外は転送しない
  if (targets && !isTarget(d)) {
    if (Date.now() - lastRefresh > MISS_REFRESH_MS) await refreshTargets();
    if (targets && !isTarget(d)) return;
  }

  const now = Date.now();
  if ((forwarded.get(d.id) ?? 0) > now) return;
  forwarded.set(d.id, now + DEDUPE_MS);

  const ok = await send({
    type: p.t,
    guild_id: d.guild_id,
    channel_id: d.channel_id,
    message_id: d.id,
    author_id: d.author.id,
    interaction_user_id: d.interaction_metadata?.user?.id ?? d.interaction?.user?.id ?? null,
    // Workerの textOf() と同じで、content / embeds / components(Components V2を含む)をすべて渡す
    content: d.content ?? "",
    embeds: d.embeds ?? [],
    components: d.components ?? [],
    timestamp: d.timestamp,
  });
  // 送れなかったときは、あとのイベントで再度送れるようにしておく(それでも駄目ならWorker側のcronが拾う)
  if (!ok) forwarded.delete(d.id);
  // ③の活動カウントは、ここに追加する(本文は読まず、サーバーID・ユーザーIDだけを数える。メッセージごとにWorkerへは送らず、メモリで集計してまとめて送る)
});

// ---- リアクションロール(/rr)と投票(/poll): 割り当てのあるメッセージ・受付中の投票へのリアクションだけ転送する ----
// 付与・削除の判断はWorker側。ここはリアクションの付け外しを届けるだけ(botのリアクションは無視する)
const REACTION_TYPES = { MESSAGE_REACTION_ADD: "REACTION_ADD", MESSAGE_REACTION_REMOVE: "REACTION_REMOVE" };
// 受け取った順番(ms、必ず増える)。Worker は並べて処理するので、投票(/poll)はこの順番で付け外しを並べ直す
let lastReactionAt = 0;
const reactionAt = () => (lastReactionAt = Math.max(Date.now(), lastReactionAt + 1));
client.on("raw", async (p) => {
  const type = REACTION_TYPES[p.t];
  if (!type) return;
  const d = p.d;
  if (!d?.guild_id || !d.user_id || d.user_id === client.user?.id || d.member?.user?.bot) return;

  // リアクションは数が多いので、一覧にないときに取り直しはしない(/rr の設定を変えると Worker が /refresh で取り直させる)
  if (rrMessages && !rrMessages.has(d.message_id)) return;

  await send({
    type,
    guild_id: d.guild_id,
    channel_id: d.channel_id,
    message_id: d.message_id,
    user_id: d.user_id,
    emoji: { id: d.emoji?.id ?? null, name: d.emoji?.name ?? null },
    roles: d.member?.roles, // 付けたときだけ届く(投票の「投票できるロール」の確認に使う)
    at: reactionAt(),
  });
});

// ---- ハニーポット(/secure panel のハニーポット): ハニーポットのチャンネルへの、人による投稿だけ転送する(本文は送らない) ----
client.on("raw", async (p) => {
  if (p.t !== "MESSAGE_CREATE") return;
  const d = p.d;
  if (!d?.guild_id || !d.author?.id || d.author.bot || d.webhook_id) return;
  // 一覧がまだ取れていない(null)間は転送しない(ハニーポット以外の、すべての投稿を送ってしまうため)
  if (!honeypotChannels) return;
  // 投稿は数が多いので、一覧にないときに取り直しはしない(設定を変えると Worker が /refresh で取り直させる)
  if (!honeypotChannels.has(d.channel_id)) return;
  await send({ type: "HONEYPOT", guild_id: d.guild_id, channel_id: d.channel_id, message_id: d.id, author_id: d.author.id, roles: d.member?.roles ?? [] });
});

// ---- 荒らし対策(/secure panel の荒らし対策 = Heat): 計算は gateway/heat.js(このメモリだけで行い、ラインを超えたときだけ Worker に送る) ----
// スタッフ(オーナー・管理者・「サーバーの管理」)か。Worker の lib/roles.js isStaff と同じ判定を、discord.js のキャッシュ(Guilds インテント)で行う
const STAFF_BITS = (1n << 3n) | (1n << 5n);
function isStaffCached(gid, uid, roleIds) {
  const guild = client.guilds.cache.get(gid);
  if (!guild) return false;
  if (guild.ownerId === uid) return true;
  let p = guild.roles.cache.get(gid)?.permissions.bitfield ?? 0n;
  for (const id of roleIds) p |= guild.roles.cache.get(id)?.permissions.bitfield ?? 0n;
  return (p & STAFF_BITS) !== 0n;
}
const heat = createHeat({ send, fetchInvite: (code) => client.fetchInvite(code), guilds: () => heatGuilds, isStaff: isStaffCached });
client.on("raw", async (p) => {
  if (p.t === "MESSAGE_CREATE") await heat.onMessage(p.d);
});

// ---- Anti-Nuke(/secure panel の Anti-Nuke): 監査ログを数え、しきい値を超えたときだけ Worker に送る。計算は gateway/antinuke.js ----
const antinuke = createAntinuke({
  send,
  guilds: () => antinukeGuilds,
  ownerOf: (gid) => client.guilds.cache.get(gid)?.ownerId ?? null,
  rolePerms: (gid, rid) => client.guilds.cache.get(gid)?.roles.cache.get(rid)?.permissions.bitfield.toString() ?? null,
  selfId: () => client.user?.id ?? null,
  botRoleOf: (gid) => (client.user ? client.guilds.cache.get(gid)?.roles.botRoleFor(client.user)?.id ?? null : null),
});
// 消されるチャンネル・ロールの中身を写しておく(巻き戻し用)。raw は discord.js がキャッシュから消す前に届くので、await の前に読む
client.on("raw", (p) => {
  const d = p.d;
  if (!d?.guild_id || !antinukeGuilds?.[d.guild_id]) return;
  if (p.t === "CHANNEL_DELETE") {
    const { last_message_id, last_pin_timestamp, ...snap } = d;
    antinuke.remember(d.guild_id, d.id, snap);
  } else if (p.t === "GUILD_ROLE_DELETE") {
    const guild = client.guilds.cache.get(d.guild_id);
    const r = guild?.roles.cache.get(d.role_id);
    if (!r) return;
    // このロールの権限の上書きが付いていたチャンネル(ロールを消すと上書きも消えるので、一緒に覚えておく)
    const overwrites = [];
    for (const ch of guild.channels.cache.values()) {
      const o = ch.permissionOverwrites?.cache.get(d.role_id);
      if (o) overwrites.push({ channel: ch.id, allow: o.allow.bitfield.toString(), deny: o.deny.bitfield.toString() });
    }
    antinuke.remember(d.guild_id, d.role_id, {
      id: r.id,
      name: r.name,
      color: r.color,
      hoist: r.hoist,
      position: r.position,
      permissions: r.permissions.bitfield.toString(),
      mentionable: r.mentionable,
      unicode_emoji: r.unicodeEmoji ?? null,
      overwrites: overwrites.slice(0, 200),
    });
  } else if (p.t === "GUILD_AUDIT_LOG_ENTRY_CREATE") {
    antinuke.onAudit(d).catch((e) => console.error("antinuke:", e.message));
  }
});

// ---- ロール保護(/secure panel のロール保護): オーナー以外が保護するロールを付けた・ロールに管理者権限を足したときだけ、ROLE_GUARD を送る ----
// 判定は features/roleguard/rules.js(Worker と共有)。ロールの権限は discord.js のキャッシュ(Guilds インテント)で調べる。取り消しと確かめ直しは Worker
// 一覧がまだ取れていない(null)間は送らない(監査ログの全件を送ってしまうため)
client.on("raw", async (p) => {
  if (p.t !== "GUILD_AUDIT_LOG_ENTRY_CREATE") return;
  const d = p.d;
  const g = roleguardGuilds?.[d?.guild_id];
  if (!g) return;
  const guild = client.guilds.cache.get(d.guild_id);
  const hit = guardOf(d, g, {
    ownerId: guild?.ownerId ?? null,
    selfId: client.user?.id ?? null,
    roleOf: (rid) => {
      const r = guild?.roles.cache.get(rid);
      return r ? { perms: r.permissions.bitfield.toString(), managed: r.managed } : null;
    },
  });
  if (hit) await send({ type: "ROLE_GUARD", guild_id: d.guild_id, executor: d.user_id, reason: d.reason ?? null, ...hit });
});

// ---- Botグループ(/secure panel のBotグループ): botが入ったら BOT_JOIN として転送する ----
// botの参加(GUILD_MEMBER_ADD。Server Members Intent が必要)と、botの管理ロールの作成(GUILD_ROLE_CREATE。特権インテント不要)の両方で拾う。
// 同じbotで2回送らないよう、転送済みを覚えておく。一覧がまだ取れていない(null)間は送らない(Worker側のcronが1時間以内に拾う)
async function sendBotJoin(guildId, botId) {
  if (!botgroupGuilds?.has(guildId) || botId === client.user?.id) return;
  const key = `bot:${guildId}:${botId}`;
  const now = Date.now();
  if ((forwarded.get(key) ?? 0) > now) return;
  forwarded.set(key, now + DEDUPE_MS);
  if (!(await send({ type: "BOT_JOIN", guild_id: guildId, bot_id: botId }))) forwarded.delete(key);
}
client.on("raw", async (p) => {
  if (p.t === "GUILD_ROLE_CREATE" && p.d?.role?.tags?.bot_id) await sendBotJoin(p.d.guild_id, p.d.role.tags.bot_id);
  if (p.t === "GUILD_MEMBER_ADD" && p.d?.user?.bot) await sendBotJoin(p.d.guild_id, p.d.user.id);
});

// ---- Join Gate・Anti-Join Raid(/secure panel): 参加ごとに条件の確認と参加の Heat を計算し、当てはまったときだけ送る。計算は gateway/joins.js ----
const joins = createJoins({ send, guilds: () => joinGuilds });
client.on("raw", async (p) => {
  if (p.t === "GUILD_MEMBER_ADD") await joins.onMemberAdd(p.d);
});

// ---- 認証(/secure panel の認証): 参加時に未認証ロールを付けるサーバーの参加だけ転送する ----
client.on("raw", async (p) => {
  if (p.t !== "GUILD_MEMBER_ADD") return;
  const d = p.d;
  if (!d?.guild_id || !d.user?.id || d.user.bot) return;
  // 参加は大きなサーバーでは多いので、一覧にないときに取り直しはしない(設定を変えると Worker が /refresh で取り直させる)
  if (verifyGuilds && !verifyGuilds.has(d.guild_id)) return;
  await send({ type: "MEMBER_ADD", guild_id: d.guild_id, user_id: d.user.id, bot: Boolean(d.user.bot) });
});

client.once("clientReady", (c) => {
  console.log(`Gateway接続: ${c.user.tag} / ${c.guilds.cache.size} servers`);
  requestCatchup("起動");
});
// セッションが切れて作り直されたとき(再起動・長い切断のあと)も、取りこぼしの回収を頼む。続きから再開(resume)できたときは、Discordが取りこぼしを再送するので不要
client.on("shardReady", (id) => requestCatchup(`shard ${id} 接続`));
client.on("shardDisconnect", (e, id) => console.warn(`shard ${id} 切断 code=${e.code}`));
client.on("error", (e) => console.error("client error:", e));

// ---- 接続できないときの原因調査 ----
// ログインが止まったまま(ログイン失敗も接続も出ない)になるのは、多くはDiscordのレート制限(Renderの共有IPがまとめて制限されることがある)。
// 最後に起きたことを覚えておき、ログと /health(/gateway check)に出す
let lastIssue = null;
const issue = (msg) => {
  lastIssue = { at: new Date().toISOString(), msg };
  console.warn(msg);
};
client.rest.on("rateLimited", (r) => issue(`REST レート制限: ${r.method} ${r.route} ${r.timeToReset}ms待ち (global=${r.global}, limit=${r.limit})`));
client.on("invalidated", () => issue("セッションが無効になりました"));
client.on("shardError", (e, id) => issue(`shard ${id} エラー: ${e.message}`));
client.on("shardReconnecting", (id) => console.warn(`shard ${id} 再接続中`));
client.on("shardResume", (id, n) => console.log(`shard ${id} 再開 (${n}件)`));
// 接続までの経過(ハートビートの記録は多いので除く)。接続できるまでだけ出す
client.on("debug", (m) => {
  if (!client.isReady() && !/heartbeat|token/i.test(m)) console.log(`[debug] ${m}`);
});

// ログイン前に、このサーバー(RenderのIP)からDiscord APIを呼べるか確認する。待つ必要があれば、その時間(ms)を返す
//   429 … レート制限中。retry-after の間は何度試しても接続できず、試すほど長引くことがあるので、明けるまで待つ
//   接続回数の上限(1日1000回など)に達している … リセットまで待つ
async function probeDiscord() {
  try {
    const r = await fetch("https://discord.com/api/v10/gateway/bot", { headers: { Authorization: `Bot ${DISCORD_TOKEN}` }, signal: AbortSignal.timeout(10_000) });
    const text = await r.text();
    if (r.ok) {
      const s = JSON.parse(text).session_start_limit ?? {};
      console.log(`Discord API: OK / 接続の残り回数 ${s.remaining}/${s.total} (リセットまで${Math.round((s.reset_after ?? 0) / 60000)}分)`);
      if (s.remaining === 0) {
        issue(`接続の上限(1日${s.total}回)に達しています。${Math.round((s.reset_after ?? 0) / 60000)}分後まで待ってから接続します`);
        return s.reset_after ?? 60_000;
      }
      return 0;
    }
    if (r.status === 429) {
      const sec = Number(r.headers.get("retry-after")) || 60;
      const cf = /cloudflare|1015/i.test(text);
      const scope = r.headers.get("x-ratelimit-scope") ?? (/"global"\s*:\s*true/.test(text) ? "global" : "不明");
      issue(
        `Discord API 429(${cf ? "CloudflareによるIPの遮断" : `scope=${scope}`}): ${Math.ceil(sec / 60)}分後まで待ってから接続します。` +
          "RenderはIPを他の利用者と共有しているので、他のbotの影響で制限されることがあります(Renderで手動で再デプロイするとIPが変わって直ることがある)"
      );
      return sec * 1000;
    }
    if (r.status === 401) issue("Discord API 401: DISCORD_TOKENが無効です");
    else issue(`Discord API ${r.status}: ${text.slice(0, 200)}`);
  } catch (e) {
    issue(`Discord APIに接続できません: ${e.message}`);
  }
  return 0; // 判断できないときは、とりあえず接続してみる
}

// 待つ必要がなくなるまで待ってからログインする。待っている間は、見張りによる再起動もしない(再起動して試すと制限が長引くため)
let waitUntil = 0;
async function start() {
  const wait = await probeDiscord();
  if (wait > 0) {
    waitUntil = Date.now() + wait + 5_000;
    setTimeout(start, wait + 5_000);
    return;
  }
  waitUntil = 0;
  client.login(DISCORD_TOKEN).catch((e) => {
    console.error("ログイン失敗:", e.message);
    if (/disallowed intents/i.test(e.message)) {
      console.error("→ Developer Portal(Bot → Privileged Gateway Intents)で、ENABLE_MESSAGE_CONTENT / ENABLE_GUILD_MEMBERS に対応するIntentを有効にするか、その環境変数を外してください");
    }
    process.exit(1);
  });
}

// ---- /health: Cloudflare Cronからのpingでスリープを防ぐ。状態確認にも使う ----
// /health?deep=1 は、Render → Worker(シークレット認証)も試して結果を返す(/gateway check コマンド用)
let lastDeep = { at: 0, result: null };
async function pingWorker() {
  if (lastDeep.result && Date.now() - lastDeep.at < 5000) return lastDeep.result; // 連打対策
  const t = Date.now();
  let result;
  try {
    const res = await fetch(`${WORKER_URL}/internal/gateway`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${GATEWAY_SECRET}` },
      body: JSON.stringify({ type: "PING" }),
      signal: AbortSignal.timeout(8000),
    });
    result = { ok: res.ok, status: res.status, ms: Date.now() - t };
  } catch (e) {
    result = { ok: false, error: e.name === "TimeoutError" ? "応答なし(タイムアウト)" : e.message, ms: Date.now() - t };
  }
  lastDeep = { at: Date.now(), result };
  return result;
}

http
  .createServer(async (req, res) => {
    const u = new URL(req.url, "http://localhost");
    if (u.pathname === "/health") {
      const body = {
        ok: true,
        ready: client.isReady(),
        uptimeSec: Math.round(process.uptime()),
        wsPing: client.ws.ping,
        issue: lastIssue,
        members: MEMBERS,
        content: ENABLE_MESSAGE_CONTENT === "1",
        heat: { guilds: Object.keys(heatGuilds ?? {}).length, users: heat.size() },
        antinuke: { guilds: Object.keys(antinukeGuilds ?? {}).length, watching: antinuke.size() },
        joins: { guilds: Object.keys(joinGuilds ?? {}).length, raiding: joins.raiding() },
        roleguard: { guilds: Object.keys(roleguardGuilds ?? {}).length },
      };
      if (u.searchParams.get("deep") === "1") body.worker = await pingWorker();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
      return;
    }
    // 設定を変えたWorkerからの合図: 転送先の一覧をすぐに取り直す(シークレット認証)
    if (u.pathname === "/refresh" && req.method === "POST") {
      if (req.headers.authorization !== `Bearer ${GATEWAY_SECRET}`) {
        res.writeHead(401).end();
        return;
      }
      await refreshTargets();
      res.writeHead(200).end("ok");
      return;
    }
    res.writeHead(404).end();
  })
  .listen(Number(PORT), () => console.log(`listening :${PORT}`));

// ---- 定期処理: 転送先の一覧の更新と、転送済みメッセージIDの掃除 ----
refreshTargets();
setInterval(refreshTargets, REFRESH_MS);
setInterval(() => {
  const now = Date.now();
  for (const [id, exp] of forwarded) if (exp <= now) forwarded.delete(id);
  heat.cleanup(now); // 荒らし対策: 発言がなくなった人・オフにしたサーバーの人を消す
  antinuke.cleanup(now); // Anti-Nuke: 古い写し・操作のない人を消す
  joins.cleanup(now); // Join Gate・Anti-Join Raid: 参加のなくなったサーバーを消す
}, 5 * 60_000);

// ---- 見張り: 接続できない状態が3分続いたら終了して、Renderに再起動してもらう ----
let notReady = 0;
setInterval(() => {
  // レート制限が明けるのを待っている間は数えない
  notReady = client.isReady() || Date.now() < waitUntil ? 0 : notReady + 1;
  if (notReady >= 3) {
    console.error("Gateway未接続が続いたので再起動します");
    process.exit(1);
  }
}, 60_000);

process.on("unhandledRejection", (e) => console.error("unhandledRejection:", e));
process.on("SIGTERM", async () => {
  await client.destroy();
  process.exit(0);
});

start();

// 認証の Web認証(サブ垢対策)。認証パネルのボタン → 本人だけに見えるリンク → Worker のページ(/v/<token>)で認証する
//   ・ページで、ブラウザに保存するランダムな端末ID(localStorage と Cookie)と、ブラウザのフィンガープリントを作って送る
//   ・Worker 側で IP(CF-Connecting-IP)と request.cf(Tor は国コード T1、VPN はデータセンターの ASN で推測)を見る
//   ・ブラウザのタイムゾーンと、Cloudflare が IP から推定したタイムゾーン(cf.timezone)の時差が違えば、VPN の可能性としてログに出す(保存しない)
//   ・端末ID・フィンガープリント・IP は、サーバーごとに別の値になる HMAC にしてから照合・保存する(store.js。生の値は保存しない)
//   ・端末IDの一致、またはフィンガープリントとIPの両方の一致 → サブ垢の疑い。認証を保留し、セキュリティログの ✅承認 / ❌拒否 で決める
//     (同じ機種の端末はフィンガープリントが同じになりやすいので、フィンガープリントだけ・IPだけの一致はログに参考として出すだけ)
// token: <サーバー>.<ユーザー>.<期限>.<署名>(lib/challenge.js。何も保存しない)
// custom_id: verify_rv:ok|ng:<ユーザー>(承認待ちのログのボタン)
// KV: verify:pend:<サーバー>:<ユーザー> = "1"(承認待ち。1日)/ "ng"(拒否された。7日)
import { dc, editOriginal } from "../../lib/discord.js";
import { json, reply, canManage } from "../../lib/interactions.js";
import { sign, expOf, expired } from "../../lib/challenge.js";
import { secureLog } from "../secure/store.js";
import { loadVc } from "./config.js";
import { precheck, applyRoles, ROLE_FAIL_LOG, ROLE_FAIL_TEXT } from "./grant.js";
import { hashReady, markHash, findMatches, saveMarks, purgeMarks } from "./store.js";
import { VPN_ASNS } from "./asn.js";
import { verifyPaused, VERIFY_PAUSED_TEXT } from "../joinraid/state.js";

const LINK_MS = 10 * 60_000; // リンクの有効期限
export const RETENTION_DAYS = 180; // 記録を残す日数
const DAY = 24 * 60 * 60_000;
const PEND_TTL = 24 * 60 * 60; // 承認待ちの目印(秒)。この間に押し直してもログを増やさない
const NG_TTL = 7 * 24 * 60 * 60; // 拒否されたことを覚えておく期間(秒)
const pendKey = (gid, uid) => `verify:pend:${gid}:${uid}`;
const KIND_NAMES = { d: "端末ID", f: "フィンガープリント", i: "IP" };

// ---------- リンク ----------
export async function webLink(env, origin, gid, uid) {
  const exp = expOf(LINK_MS);
  return `${origin}/v/${gid}.${uid}.${exp}.${await sign(env, "verifyweb", `${gid}:${uid}:${exp}`)}`;
}

// /v/<token> → { gid, uid } / { expired: true } / null(形・署名が違う)
async function parseToken(env, path) {
  const m = path.match(/^\/v\/(\d{15,25})\.(\d{15,25})\.([0-9a-z]{1,12})\.([0-9a-f]{24})$/);
  if (!m) return null;
  const [, gid, uid, exp, sig] = m;
  if ((await sign(env, "verifyweb", `${gid}:${uid}:${exp}`)) !== sig) return null;
  if (expired(exp)) return { expired: true };
  return { gid, uid };
}

// ---------- 接続元 ----------
// IP の照合用の値。IPv6 は同じ回線でも末尾が変わるので、先頭 /64 にそろえる
export function ipKey(ip) {
  if (!ip) return null;
  if (!ip.includes(":")) return ip;
  const [head, tail = ""] = ip.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const full = [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
  return `${full.slice(0, 4).map((x) => parseInt(x || "0", 16).toString(16)).join(":")}::/64`;
}

// Tor(Cloudflare の国コード T1)と、VPN・データセンターの推測(ASN の一覧)
function networkOf(req) {
  const cf = req.cf ?? {};
  const tor = cf.country === "T1";
  return { tor, vpn: !tor && VPN_ASNS.has(Number(cf.asn)), asn: cf.asn, org: cf.asOrganization };
}

// タイムゾーンの食い違い。名前ではなく今の UTC からのずれで比べる(別名や、同じ時差の隣の地域は一致とみなす)
// 違えばログに出す文、同じ・比べられないなら null。判定には使わず、ログの参考にするだけ(海外旅行中なども食い違う)
const TZ_RE = /^[A-Za-z0-9_+\-\/]{1,64}$/;
function utcOffset(tz, now) {
  if (typeof tz !== "string" || !TZ_RE.test(tz)) return null;
  try {
    const name = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longOffset" }).formatToParts(now).find((p) => p.type === "timeZoneName")?.value ?? "";
    if (name === "GMT") return 0;
    const m = name.match(/^GMT([+-])(\d{1,2})(?::(\d{2}))?$/);
    return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : null;
  } catch {
    return null; // 存在しないタイムゾーン
  }
}
const offsetText = (min) => `UTC${min < 0 ? "-" : "+"}${Math.floor(Math.abs(min) / 60)}${Math.abs(min) % 60 ? `:${String(Math.abs(min) % 60).padStart(2, "0")}` : ""}`;
export function tzNote(browserTz, cfTz, now = new Date()) {
  const a = utcOffset(browserTz, now);
  const b = utcOffset(cfTz, now);
  if (a === null || b === null || a === b) return null;
  return `タイムゾーンの不一致: ブラウザ ${browserTz}(${offsetText(a)})/ 接続元の推定 ${cfTz}(${offsetText(b)})。VPN の可能性(海外旅行中などでも起きる)`;
}

const res = (state, message) => ({ state, message });
const kindsText = (kinds) => ["d", "f", "i"].filter((k) => kinds.has(k)).map((k) => KIND_NAMES[k]).join("・");

// ---------- 判定(ページの「同意して認証」から) ----------
// body = { d: 端末ID(32桁の16進数), f: フィンガープリント(64桁の16進数), z: ブラウザのタイムゾーン(比べるだけで保存しない) }
// 戻り値: { state: ok / pending / rejected / blocked / error, message }
export async function verifyWeb(env, req, gid, uid, body) {
  if (!hashReady(env)) return res("error", "Web認証の準備ができていません。管理者に連絡してください。");
  const d = /^[0-9a-f]{32}$/.test(body?.d ?? "") ? body.d : null;
  const f = /^[0-9a-f]{64}$/.test(body?.f ?? "") ? body.f : null;
  if (!d || !f) return res("error", "ブラウザの情報を取得できませんでした。別のブラウザでお試しください。");

  const [cfg, paused] = await Promise.all([loadVc(env, gid), verifyPaused(env, gid)]);
  if (paused) return res("error", VERIFY_PAUSED_TEXT); // Anti-Join Raid の対応中
  if (cfg.method !== "web") return res("error", "このサーバーでは、いまは Web認証を使っていません。Discord の認証パネルのボタンから、もう一度始めてください。");
  const pend = await env.KV.get(pendKey(gid, uid));
  if (pend === "ng") return res("rejected", "このアカウントの認証は、管理者に拒否されました。");
  if (pend) return res("pending", "管理者の確認待ちです。承認されると、自動でロールが付きます。");

  const mr = await dc(env, `/guilds/${gid}/members/${uid}`);
  if (mr.status === 404) return res("error", "サーバーに参加していないようです。参加してから、もう一度お試しください。");
  if (!mr.ok) return res("error", `確認できませんでした(${mr.status})。しばらくしてから、もう一度お試しください。`);
  const member = await mr.json();
  const problem = precheck(member, cfg);
  if (problem) return res(problem === "すでに認証済みです。" ? "ok" : "error", problem);

  // Tor・VPN: サーバーの設定に従う(拒否なら記録しない)
  const net = networkOf(req);
  const netNotes = [];
  for (const [hit, policy, name] of [
    [net.tor, cfg.torPolicy, "Tor"],
    [net.vpn, cfg.vpnPolicy, "VPN・データセンター(推測)"],
  ]) {
    if (!hit || policy === "allow") continue;
    const via = `${name}${net.asn ? `(AS${net.asn}${net.org ? ` ${net.org}` : ""})` : ""}`;
    if (policy === "block") {
      await secureLog(env, gid, { title: "🚫 認証を拒否(Tor・VPN)", description: `<@${uid}>(${uid})が ${via} から認証しようとしたので、拒否しました。`, color: 0xed4245 });
      return res("blocked", `${name}からは認証できません。VPN などを切ってから、もう一度お試しください。`);
    }
    netNotes.push(`接続元: ${via}`);
  }
  const tz = tzNote(body.z, req.cf?.timezone);
  if (tz) netNotes.push(tz);

  // 照合してから記録する(拒否された人のサブ垢も、あとで見つけられるように)
  const ip = ipKey(req.headers.get("CF-Connecting-IP"));
  const hashes = { d: await markHash(env, gid, "d", d), f: await markHash(env, gid, "f", f), i: ip ? await markHash(env, gid, "i", ip) : null };
  const rows = await findMatches(env, gid, uid, hashes);
  await saveMarks(env, gid, uid, hashes);

  const byUser = new Map();
  for (const r of rows) {
    if (!byUser.has(r.user_id)) byUser.set(r.user_id, new Set());
    byUser.get(r.user_id).add(r.kind);
  }
  const strong = [];
  const weak = [];
  for (const [u, kinds] of byUser) (kinds.has("d") || (kinds.has("f") && kinds.has("i")) ? strong : weak).push(`- <@${u}>: ${kindsText(kinds)}`);

  // サブ垢の疑い: 保留して、セキュリティログで管理者に決めてもらう
  if (strong.length) {
    const posted = await secureLog(
      env,
      gid,
      {
        title: "🕵️ サブ垢の疑い(認証を保留)",
        description: [
          `<@${uid}>(${uid})が Web認証をしようとしました。すでに記録のある次のアカウントと一致しています:`,
          ...strong.slice(0, 15),
          ...(weak.length ? ["参考(IPだけ・フィンガープリントだけの一致):", ...weak.slice(0, 10)] : []),
          ...netNotes,
          "",
          "同じ人のサブ垢でなければ(家族で同じ端末を使っているなど)、✅ 承認してください。",
        ]
          .join("\n")
          .slice(0, 4000),
        color: 0xf0b232,
      },
      {
        components: [
          {
            type: 1,
            components: [
              { type: 2, style: 3, custom_id: `verify_rv:ok:${uid}`, label: "承認", emoji: { name: "✅" } },
              { type: 2, style: 4, custom_id: `verify_rv:ng:${uid}`, label: "拒否", emoji: { name: "❌" } },
            ],
          },
        ],
      }
    );
    if (!posted) return res("error", "管理者の確認が必要ですが、管理者に知らせることができませんでした。管理者に連絡してください。");
    await env.KV.put(pendKey(gid, uid), "1", { expirationTtl: PEND_TTL });
    return res("pending", "管理者の確認待ちです。承認されると、自動でロールが付きます。");
  }

  if (!(await applyRoles(env, gid, uid, member.roles, cfg, "認証(Web)"))) {
    await secureLog(env, gid, ROLE_FAIL_LOG(uid));
    return res("error", ROLE_FAIL_TEXT);
  }
  await secureLog(env, gid, {
    title: "✅ 認証(Web)",
    description: [`<@${uid}> が認証しました`, ...(weak.length ? ["参考(サブ垢とはみなしていない一致):", ...weak.slice(0, 10)] : []), ...netNotes].join("\n").slice(0, 4000),
    color: 0x57f287,
  });
  return res("ok", "✅ 認証しました。Discord に戻ってください。");
}

// ---------- 承認・拒否(セキュリティログのボタン) ----------
export async function handleReview(i, env, ctx) {
  if (!canManage(i)) return reply("この操作には「サーバーの管理」権限が必要です。");
  const [, act, uid] = i.data.custom_id.split(":");
  const gid = i.guild_id;
  const by = i.member.user;
  const embed = i.message?.embeds?.[0] ?? {};
  // 結果をログの埋め込みに書き足して、ボタンを消す
  const done = (line, color) => ({ embeds: [{ ...embed, color, description: `${embed.description ?? ""}\n\n${line}`.slice(0, 4000) }], components: [], allowed_mentions: { parse: [] } });

  if (act === "ng") {
    await env.KV.put(pendKey(gid, uid), "ng", { expirationTtl: NG_TTL });
    return json({ type: 7, data: done(`❌ <@${by.id}> が拒否しました(ロールは付けていません)。`, 0xed4245) });
  }
  if (act !== "ok") return reply("未対応の操作です。");

  ctx.waitUntil(
    (async () => {
      const cfg = await loadVc(env, gid);
      const mr = await dc(env, `/guilds/${gid}/members/${uid}`);
      let line;
      let color = 0xed4245;
      if (!mr.ok) line = `⚠️ ${mr.status === 404 ? "サーバーにいないため" : `メンバー情報を取得できず(${mr.status})`}、承認できませんでした。`;
      else if (await applyRoles(env, gid, uid, (await mr.json()).roles, cfg, `認証(Web): 承認 (${by.username})`)) {
        await env.KV.delete(pendKey(gid, uid)).catch(() => {});
        line = `✅ <@${by.id}> が承認しました(ロールを付けました)。`;
        color = 0x57f287;
      } else line = `⚠️ ロールを変更できませんでした。botの「ロールの管理」権限と、botのロールの位置を確認してください。`;
      await editOriginal(i, done(line, color));
    })().catch((e) => editOriginal(i, `⚠️ 失敗しました(${e.message})`))
  );
  return json({ type: 6 });
}

// ---------- cron: 古い記録を1日1回消す(日本時間 4:13) ----------
export async function scheduled(env) {
  const now = new Date();
  if (now.getUTCHours() !== 19 || now.getUTCMinutes() !== 13) return;
  try {
    await purgeMarks(env, now.getTime() - RETENTION_DAYS * DAY);
  } catch {
    // マイグレーション 010-verify-web.sql が未適用
  }
}

// ---------- ページ ----------
const SECURITY_HEADERS = { "cache-control": "no-store", "referrer-policy": "no-referrer", "x-frame-options": "DENY", "x-content-type-options": "nosniff" };

export async function handleWeb(req, env) {
  const url = new URL(req.url);
  const t = await parseToken(env, url.pathname);
  if (req.method === "GET") {
    const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    return new Response(renderPage(t, nonce), {
      headers: {
        ...SECURITY_HEADERS,
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      },
    });
  }
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
  const out = (body, status = 200) => Response.json(body, { status, headers: SECURITY_HEADERS });
  if (!t) return out(res("error", "リンクが正しくありません。Discord の認証パネルのボタンから、もう一度始めてください。"), 400);
  if (t.expired) return out(res("error", "リンクの期限が切れました。Discord の認証パネルのボタンから、もう一度始めてください。"), 400);
  let body;
  try {
    body = await req.json();
  } catch {
    return out(res("error", "送信された内容が正しくありません。"), 400);
  }
  try {
    return out(await verifyWeb(env, req, t.gid, t.uid, body));
  } catch (e) {
    console.error(`verify web: guild ${t.gid} user ${t.uid}: ${e.message}`);
    return out(res("error", "エラーが発生しました。しばらくしてから、もう一度お試しください。"), 500);
  }
}

// サーバー名などのサーバーの情報は出さない(リンクを知っている人なら誰でも開けるため)
function renderPage(t, nonce) {
  const body = !t
    ? `<p class="msg error">リンクが正しくありません。Discord の認証パネルのボタンから、もう一度始めてください。</p>`
    : t.expired
      ? `<p class="msg error">リンクの期限が切れました。Discord の認証パネルのボタンから、もう一度始めてください。</p>`
      : `<p>サブアカウント対策のため、次の情報を確認します。</p>
<ul>
<li>この端末・ブラウザに保存するランダムなID</li>
<li>ブラウザの特徴(画面の大きさ・タイムゾーン・描画の特徴など)から作った値</li>
<li>IPアドレスと、接続元のネットワーク(Tor・VPN かどうか。ブラウザのタイムゾーンと接続元の地域が合っているか)</li>
</ul>
<p class="note">これらはそのまま保存せず、このサーバー専用の値(ハッシュ)にしてから保存し、${RETENTION_DAYS}日で消します。ほかのサーバーの記録とは結びつきません。詳しくは <a href="/privacy" target="_blank" rel="noopener">プライバシーポリシー</a> をご覧ください。認証すると、<a href="/terms" target="_blank" rel="noopener">利用規約</a> に同意したものとみなします。</p>
<button id="go">同意して認証する</button>
<p id="out" class="msg" hidden></p>`;
  return `<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>認証</title>
<style nonce="${nonce}">
body{margin:0;font-family:system-ui,-apple-system,"Hiragino Sans","Yu Gothic UI",sans-serif;background:#313338;color:#dbdee1;display:flex;min-height:100vh;align-items:center;justify-content:center}
main{background:#2b2d31;border-radius:12px;padding:28px;max-width:440px;margin:16px;line-height:1.7}
h1{margin:0 0 12px;font-size:22px;color:#f2f3f5}ul{padding-left:20px}.note{font-size:13px;color:#b5bac1}a{color:#00a8fc}
button{width:100%;padding:12px;border:0;border-radius:6px;background:#248046;color:#fff;font-size:16px;cursor:pointer}button:disabled{opacity:.6;cursor:default}
.msg{padding:10px 12px;border-radius:6px;background:#383a40}.ok{border-left:4px solid #23a55a}.pending{border-left:4px solid #f0b232}.error,.blocked,.rejected{border-left:4px solid #f23f43}
</style></head><body><main><h1>✅ 認証</h1>${body}</main>
${
  t && !t.expired
    ? `<script nonce="${nonce}">
const hex=(b)=>[...new Uint8Array(b)].map((x)=>x.toString(16).padStart(2,"0")).join("");
const K="ffbot_vid";
function deviceId(){
  let v=null;
  try{v=localStorage.getItem(K)}catch(e){}
  if(!/^[0-9a-f]{32}$/.test(v||"")){const m=document.cookie.match(/(?:^|;\\s*)ffbot_vid=([0-9a-f]{32})/);v=m?m[1]:hex(crypto.getRandomValues(new Uint8Array(16)))}
  try{localStorage.setItem(K,v)}catch(e){}
  document.cookie=K+"="+v+"; Max-Age=34560000; Path=/v; SameSite=Lax; Secure";
  return v;
}
function canvasFp(){
  try{const c=document.createElement("canvas");c.width=240;c.height=60;const x=c.getContext("2d");
    x.textBaseline="top";x.font="16px Arial";x.fillStyle="#f60";x.fillRect(100,1,62,20);
    x.fillStyle="#069";x.fillText("FFBot 認証 \\u2713 \\ud83d\\ude00",2,15);x.fillStyle="rgba(102,204,0,0.7)";x.fillText("FFBot 認証 \\u2713 \\ud83d\\ude00",4,17);
    return c.toDataURL();}catch(e){return ""}
}
function webgl(){
  try{const g=document.createElement("canvas").getContext("webgl");const e=g.getExtension("WEBGL_debug_renderer_info");
    return [g.getParameter(e?e.UNMASKED_VENDOR_WEBGL:g.VENDOR),g.getParameter(e?e.UNMASKED_RENDERER_WEBGL:g.RENDERER)].join("|");}catch(e){return ""}
}
async function fingerprint(){
  const n=navigator;
  const parts=[n.platform,(n.languages||[]).join(","),Intl.DateTimeFormat().resolvedOptions().timeZone,
    Math.max(screen.width,screen.height)+"x"+Math.min(screen.width,screen.height)+"x"+screen.colorDepth,
    devicePixelRatio,n.hardwareConcurrency,n.deviceMemory,n.maxTouchPoints,canvasFp(),webgl()];
  return hex(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(parts.join("\\n"))));
}
const go=document.getElementById("go"),out=document.getElementById("out");
function show(r){out.hidden=false;out.className="msg "+r.state;out.textContent=r.message;go.hidden=r.state!=="error";go.disabled=false;go.textContent="もう一度試す"}
go.addEventListener("click",async()=>{
  go.disabled=true;go.textContent="確認しています…";
  try{const r=await fetch(location.pathname,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({d:deviceId(),f:await fingerprint(),z:Intl.DateTimeFormat().resolvedOptions().timeZone})});
    show(await r.json());}catch(e){show({state:"error",message:"通信に失敗しました。もう一度お試しください。"})}
});
</script>`
    : ""
}
</body></html>`;
}

// 機能(カテゴリ)の一覧。新しい機能は features/<名前>/ を作って、ここに1行足すだけ。
// command のない機能が gatewayTargets を持つときは、key(一覧の名前)も export する(verify、honeypot、botgroup、heat、antinuke、joingate、roleguard)
// 各機能は次を export する:
//   command             (任意) スラッシュコマンドの定義(登録用)。ボタンだけを扱う機能(ticket)にはない
//   commands            (任意) 追加のコマンドの定義の配列(右クリックのアプリメニューなど。warn)。handleCommand に届く
//   handleAutocomplete  (任意) オプションの入力候補 (i, env) → 候補の配列 [{ name, value }](warn の理由)
//   handleCommand       (command があれば) スラッシュコマンドの処理 (i, env, ctx)
//   prefix              (任意) ボタン・モーダルの custom_id の先頭
//   handleComponent     (任意) ボタン・モーダルの処理 (i, env, ctx)
//   scheduled           (任意) 毎分のcronで呼ばれる処理 (env, budget)。budget.left はDiscord APIを呼べる残り回数(使ったら減らす)
//   gatewayTargets      (任意) Gateway(Render)が転送前の絞り込みに使う一覧を返す (env)。/internal/targets に { [コマンド名]: 一覧 } で載る
//   handleGatewayEvent  (任意) Gateway(Render)から転送されたイベントの処理 (event, env, ctx)
//                       event.type は MESSAGE_CREATE / MESSAGE_UPDATE / READY / REACTION_ADD / REACTION_REMOVE / MEMBER_ADD / HONEYPOT / BOT_JOIN / HEAT / HEAT_REPORT / NUKE / NUKE_MORE / JOIN_GATE / JOIN_RAID / JOIN_RAID_MORE / ROLE_GUARD / PING(疎通確認用。無視してよい)
import * as bump from "./bump/index.js";
import * as ticket from "./ticket/index.js";
import * as gateway from "./gateway/index.js";
import * as rr from "./rr/index.js";
import * as poll from "./poll/index.js";
import * as channelrole from "./channelrole/index.js";
import * as permsim from "./permsim/index.js";
import * as secure from "./secure/index.js";
import * as permscan from "./permscan/index.js";
import * as verify from "./verify/index.js";
import * as lockdown from "./lockdown/index.js";
import * as honeypot from "./honeypot/index.js";
import * as botgroup from "./botgroup/index.js";
import * as warn from "./warn/index.js";
import * as heat from "./heat/index.js";
import * as antinuke from "./antinuke/index.js";
import * as joingate from "./joingate/index.js";
import * as joinraid from "./joinraid/index.js";
import * as roleguard from "./roleguard/index.js";

// 並び順は、毎分のcronで budget(Discord APIの残り回数)を使う順番でもある。緊急の lockdown を先にする
export const features = [lockdown, bump, secure, ticket, verify, honeypot, permscan, botgroup, warn, heat, antinuke, joingate, joinraid, roleguard, gateway, rr, poll, channelrole, permsim];

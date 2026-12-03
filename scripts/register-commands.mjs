// スラッシュコマンドを登録する(コマンドを変えたときだけ実行)
//   DISCORD_TOKEN=... DISCORD_APP_ID=... npm run register
// GitHub Actions の「Register Discord commands」からも実行できる
//
// 構成: 機能ごとにトップレベルのコマンド(カテゴリ)を作り、その下にサブコマンドを置く
//   /bump setup | status | disable | backfill
//   /ticket panel | config | edit
//   (多機能化するときは /xxx を追加して commands 配列に足す)
import { BOARDS } from "../boards.js";

const { DISCORD_TOKEN, DISCORD_APP_ID } = process.env;
if (!DISCORD_TOKEN || !DISCORD_APP_ID) {
  console.error("DISCORD_TOKEN と DISCORD_APP_ID を環境変数に設定してください");
  process.exit(1);
}

// 「サーバーの管理」権限(1<<5)を持つ人だけに表示する。サーバー内でのみ使える
const base = { default_member_permissions: "32", contexts: [0], integration_types: [0] };

// ---- /bump カテゴリ ----
const bump = {
  ...base,
  name: "bump",
  description: "bump通知の設定・管理",
  options: [
    {
      type: 1, // SUB_COMMAND
      name: "setup",
      description: "bump通知のチャンネルとメンションロールを設定します",
      options: [
        { type: 7, name: "channel", description: "通知を送るチャンネル", required: true, channel_types: [0, 5] },
        { type: 8, name: "role", description: "通知でメンションするロール(省略するとメンションなし)", required: false },
      ],
    },
    { type: 1, name: "status", description: "現在の設定と次の通知予定を表示します" },
    { type: 1, name: "disable", description: "bump通知を停止して、設定を削除します" },
    {
      type: 1,
      name: "backfill",
      description: "過去のbumpを探して、通知を予約します",
      options: [
        {
          type: 3,
          name: "board",
          description: "対象の掲示板(省略すると全部)",
          required: false,
          choices: [{ name: "全部", value: "all" }, ...BOARDS.map((b) => ({ name: b.name, value: b.key }))],
        },
      ],
    },
  ],
};

// ---- /ticket カテゴリ ----
const ticket = {
  ...base,
  name: "ticket",
  description: "チケット(お問い合わせ)機能の設定",
  options: [
    {
      type: 1,
      name: "panel",
      description: "チケット作成パネルを送信します",
      options: [{ type: 7, name: "channel", description: "パネルを送るチャンネル", required: true, channel_types: [0, 5] }],
    },
    {
      type: 1,
      name: "config",
      description: "設定を変更します(何も指定しなければ現在の設定を表示)",
      options: [
        { type: 7, name: "category", description: "チケットを作るカテゴリ", required: false, channel_types: [4] },
        { type: 7, name: "log", description: "閉じたときにログを送るチャンネル", required: false, channel_types: [0, 5] },
        { type: 8, name: "staff", description: "チケットを見られる対応ロール", required: false },
        { type: 4, name: "cooldown", description: "起票のクールタイム(分、0でなし)", required: false, min_value: 0, max_value: 1440 },
        { type: 4, name: "max_open", description: "1人が同時に開けるチケット数", required: false, min_value: 1, max_value: 5 },
        { type: 5, name: "file", description: "起票フォームに画像添付欄をつける", required: false },
        {
          type: 3,
          name: "clear",
          description: "設定を解除して未設定に戻します",
          required: false,
          choices: [
            { name: "カテゴリ", value: "category" },
            { name: "ログチャンネル", value: "log" },
            { name: "対応ロール", value: "staff" },
          ],
        },
      ],
    },
    {
      type: 1,
      name: "edit",
      description: "パネルやフォームの文章・embedを編集します",
      options: [
        {
          type: 3,
          name: "target",
          description: "編集する対象",
          required: true,
          choices: [
            { name: "パネル(embed・ボタン)", value: "panel" },
            { name: "起票フォーム・チケット内の文面", value: "form" },
          ],
        },
      ],
    },
  ],
};

const commands = [bump, ticket];

const r = await fetch(`https://discord.com/api/v10/applications/${DISCORD_APP_ID}/commands`, {
  method: "PUT",
  headers: { Authorization: `Bot ${DISCORD_TOKEN}`, "Content-Type": "application/json" },
  body: JSON.stringify(commands),
});
console.log(r.status, await r.text());
// 失敗したときはActionsで赤い×になるようにする
if (!r.ok) process.exit(1);

// スラッシュコマンドを登録する(コマンドを変えたときだけ実行)
//   DISCORD_TOKEN=... DISCORD_APP_ID=... npm run register
// GitHub Actions の「Register Discord commands」からも実行できる
import { BOARDS } from "../boards.js";

const { DISCORD_TOKEN, DISCORD_APP_ID } = process.env;
if (!DISCORD_TOKEN || !DISCORD_APP_ID) {
  console.error("DISCORD_TOKEN と DISCORD_APP_ID を環境変数に設定してください");
  process.exit(1);
}

// 「サーバーの管理」権限(1<<5)を持つ人だけに表示する。サーバー内でのみ使える
const base = { default_member_permissions: "32", contexts: [0], integration_types: [0] };

const commands = [
  {
    ...base,
    name: "setup",
    description: "bump通知のチャンネルとメンションロールを設定します",
    options: [
      { type: 7, name: "channel", description: "通知を送るチャンネル", required: true, channel_types: [0, 5] },
      { type: 8, name: "role", description: "通知でメンションするロール(省略するとメンションなし)", required: false },
    ],
  },
  { ...base, name: "status", description: "現在の設定と次の通知予定を表示します" },
  { ...base, name: "disable", description: "bump通知を停止して、設定を削除します" },
  {
    ...base,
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
];

const r = await fetch(`https://discord.com/api/v10/applications/${DISCORD_APP_ID}/commands`, {
  method: "PUT",
  headers: { Authorization: `Bot ${DISCORD_TOKEN}`, "Content-Type": "application/json" },
  body: JSON.stringify(commands),
});
console.log(r.status, await r.text());
// 失敗したときはActionsで赤い×になるようにする
if (!r.ok) process.exit(1);

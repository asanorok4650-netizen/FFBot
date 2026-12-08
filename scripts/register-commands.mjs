// スラッシュコマンドを登録する(コマンドを変えたときだけ実行)
//   DISCORD_TOKEN=... DISCORD_APP_ID=... npm run register
// GitHub Actions の「Register Discord commands」からも実行できる
//
// コマンド定義は各機能の features/<名前>/command.js にある。ここでは features/index.js の一覧から集めるだけ
import { features } from "../features/index.js";

const { DISCORD_TOKEN, DISCORD_APP_ID } = process.env;
if (!DISCORD_TOKEN || !DISCORD_APP_ID) {
  console.error("DISCORD_TOKEN と DISCORD_APP_ID を環境変数に設定してください");
  process.exit(1);
}

// command のほか、右クリックのアプリメニューなどの追加分(commands)も登録する
const commands = features.flatMap((f) => [f.command, ...(f.commands ?? [])].filter(Boolean));

const r = await fetch(`https://discord.com/api/v10/applications/${DISCORD_APP_ID}/commands`, {
  method: "PUT",
  headers: { Authorization: `Bot ${DISCORD_TOKEN}`, "Content-Type": "application/json" },
  body: JSON.stringify(commands),
});
console.log(r.status, await r.text());
// 失敗したときはActionsで赤い×になるようにする
if (!r.ok) process.exit(1);

// /rr カテゴリのコマンド定義(scripts/register-commands.mjs が集めて登録する)
// 設定はすべてダッシュボード(セレクトメニュー・ボタン・入力欄)で行う
import { base } from "../../lib/command.js";

export const command = {
  ...base,
  name: "rr",
  description: "リアクションロールの設定",
  options: [{ type: 1, name: "dashboard", description: "ダッシュボードを開きます(メッセージごとの絵文字とロール、排他グループ)" }],
};

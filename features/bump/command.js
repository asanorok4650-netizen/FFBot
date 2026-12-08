// /bump カテゴリのコマンド定義(scripts/register-commands.mjs が集めて登録する)
// 設定はすべて編集パネル(セレクトメニュー・ボタン)で行う
import { base } from "../../lib/command.js";

export const command = {
  ...base,
  name: "bump",
  description: "bump通知の設定・管理",
  options: [{ type: 1, name: "panel", description: "編集パネルを開きます(通知チャンネル・メンションロール・掲示板、通知の予定、過去のbumpの検索)" }],
};

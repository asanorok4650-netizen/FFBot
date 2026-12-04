// /channelrole カテゴリのコマンド定義(scripts/register-commands.mjs が集めて登録する)
// 設定はすべてダッシュボード(/channelrole panel)で行う
import { base } from "../../lib/command.js";

export const command = {
  ...base,
  name: "channelrole",
  description: "チャンネルごとのロールの権限(見る・送信)を設定します",
  // 管理者寄りのコマンドなので、「チャンネルの管理」(1<<4) + 「ロールの管理」(1<<28) を持つ人だけに表示する(管理者は常に可)
  default_member_permissions: String((1n << 4n) | (1n << 28n)),
  options: [{ type: 1, name: "panel", description: "ダッシュボードを開きます(複数のチャンネル・ロールをメニューでまとめて設定)" }],
};

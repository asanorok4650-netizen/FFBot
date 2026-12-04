// /channelrole カテゴリのコマンド定義(scripts/register-commands.mjs が集めて登録する)
import { base } from "../../lib/command.js";

const channel = {
  type: 7,
  name: "channel",
  description: "対象のチャンネル(カテゴリも可)",
  required: true,
  channel_types: [0, 2, 4, 5, 13, 15],
};

export const command = {
  ...base,
  name: "channelrole",
  description: "チャンネルごとのロールの権限(見る・送信)を設定します",
  // 管理者寄りのコマンドなので、「チャンネルの管理」(1<<4) + 「ロールの管理」(1<<28) を持つ人だけに表示する(管理者は常に可)
  default_member_permissions: String((1n << 4n) | (1n << 28n)),
  options: [
    { type: 1, name: "panel", description: "ダッシュボードを開きます(複数のチャンネル・ロールをメニューでまとめて設定)" },
    {
      type: 1,
      name: "set",
      description: "1つのチャンネル×1つのロールの権限を設定します",
      options: [
        channel,
        { type: 8, name: "role", description: "対象のロール(@everyoneも可)", required: true },
        {
          type: 3,
          name: "mode",
          description: "設定内容",
          required: true,
          choices: [
            { name: "allow(見られる・送信できる)", value: "allow" },
            { name: "read-only(見られるが送信できない)", value: "read-only" },
            { name: "deny(見えない)", value: "deny" },
            { name: "reset(このコマンドで変える権限を元に戻す)", value: "reset" },
          ],
        },
      ],
    },
    { type: 1, name: "show", description: "チャンネルのロール別の権限を表示します", options: [channel] },
  ],
};

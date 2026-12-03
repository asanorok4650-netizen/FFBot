// /bump カテゴリのコマンド定義(scripts/register-commands.mjs が集めて登録する)
import { BOARDS } from "./boards.js";
import { base } from "../../lib/command.js";

export const command = {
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

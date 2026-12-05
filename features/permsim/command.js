// /permsim カテゴリのコマンド定義(scripts/register-commands.mjs が集めて登録する)
// 特定のロール・メンバーから、チャンネルがどう見えるか(見える・送信できる・どんな操作ができるか)をシミュレーションする
import { base } from "../../lib/command.js";
import { CH_TYPES } from "./core.js";

const channel = {
  type: 7,
  name: "channel",
  description: "指定すると、そのチャンネルでできる操作を詳しく表示します(省略するとサーバー全体の一覧)",
  channel_types: CH_TYPES,
};

export const command = {
  ...base,
  name: "permsim",
  description: "ロール・メンバーからチャンネルがどう見えるかをシミュレーションします",
  // 非公開チャンネルの名前も見えるので、/channelrole と同じく「チャンネルの管理」(1<<4) + 「ロールの管理」(1<<28) を持つ人だけに表示する(管理者は常に可)
  default_member_permissions: String((1n << 4n) | (1n << 28n)),
  options: [
    {
      type: 1,
      name: "role",
      description: "ロールから見た見え方(@everyone + そのロールだけを持つメンバーとして計算)",
      options: [{ type: 8, name: "role", description: "対象のロール", required: true }, channel],
    },
    {
      type: 1,
      name: "member",
      description: "メンバーから見た見え方(持っているロール・個別の上書き・管理者権限をすべて反映)",
      options: [{ type: 6, name: "member", description: "対象のメンバー", required: true }, channel],
    },
  ],
};

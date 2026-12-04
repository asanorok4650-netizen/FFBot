// /rr カテゴリのコマンド定義(scripts/register-commands.mjs が集めて登録する)
import { base } from "../../lib/command.js";

// ロールのオプションを n 個(prefix1, prefix2, ...)作る
const roleOptions = (prefix, label, n) =>
  Array.from({ length: n }, (_, k) => ({ type: 8, name: `${prefix}${k + 1}`, description: `${label}(${k + 1}つ目)`, required: false }));

const message = { type: 3, name: "message", description: "パネルのメッセージ(IDまたはメッセージリンク)", required: true };
const emoji = { type: 3, name: "emoji", description: "絵文字", required: true };

export const command = {
  ...base,
  name: "rr",
  description: "リアクションロールの設定",
  options: [
    {
      type: 1,
      name: "panel",
      description: "リアクションを付けるパネル(embed)を送信します",
      options: [
        { type: 7, name: "channel", description: "パネルを送るチャンネル", required: true, channel_types: [0, 5] },
        { type: 3, name: "title", description: "タイトル", required: false, max_length: 256 },
        { type: 3, name: "description", description: "説明文", required: false, max_length: 2000 },
      ],
    },
    {
      type: 1,
      name: "add",
      description: "リアクションにロールの付与・削除を割り当てます(同じ絵文字は上書き)",
      options: [message, emoji, ...roleOptions("add", "付与するロール", 4), ...roleOptions("remove", "外すロール", 4)],
    },
    { type: 1, name: "remove", description: "リアクションの割り当てを1つ削除します", options: [message, emoji] },
    { type: 1, name: "clear", description: "パネルの割り当てをすべて削除します", options: [message] },
    { type: 1, name: "list", description: "このサーバーの割り当てを表示します" },
    {
      type: 2,
      name: "group",
      description: "排他ロールグループ(同じグループのロールは1つだけ持てる)",
      options: [
        {
          type: 1,
          name: "set",
          description: "ロールをグループに入れます(別のグループにいたら移動)",
          options: [
            { type: 3, name: "name", description: "グループ名", required: true, max_length: 40 },
            { type: 8, name: "role1", description: "グループに入れるロール(1つ目)", required: true },
            ...[2, 3, 4, 5].map((n) => ({ type: 8, name: `role${n}`, description: `グループに入れるロール(${n}つ目)`, required: false })),
          ],
        },
        {
          type: 1,
          name: "unset",
          description: "ロールをグループから外します",
          options: [
            { type: 8, name: "role1", description: "グループから外すロール(1つ目)", required: true },
            ...[2, 3, 4, 5].map((n) => ({ type: 8, name: `role${n}`, description: `グループから外すロール(${n}つ目)`, required: false })),
          ],
        },
        { type: 1, name: "list", description: "グループの一覧を表示します" },
      ],
    },
  ],
};

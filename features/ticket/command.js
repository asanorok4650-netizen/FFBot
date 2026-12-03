// /ticket カテゴリのコマンド定義(scripts/register-commands.mjs が集めて登録する)
import { base } from "../../lib/command.js";

export const command = {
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

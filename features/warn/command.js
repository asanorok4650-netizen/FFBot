// /warn と、右クリック(アプリ)メニューの「警告する」の定義
// 表示するのは「メンバーをタイムアウト」(1<<40)を持つ人(モデレーター)。サーバーの「連携サービス」設定で変えられる
import { base } from "../../lib/command.js";
import { MAX_POINTS } from "./config.js";

const mod = { ...base, default_member_permissions: String(1n << 40n) };

export const command = {
  ...mod,
  name: "warn",
  description: "メンバーに警告する(重さの合計が警告レベル。レベルに応じて自動で処分)",
  options: [
    { type: 6, name: "user", description: "警告する人", required: true },
    { type: 3, name: "reason", description: "理由(テンプレートから選ぶか、自由に入力)", required: true, max_length: 500, autocomplete: true },
    {
      type: 4,
      name: "points",
      description: "重さ(省略するとテンプレートの点数、なければ既定の点数)",
      required: false,
      choices: Array.from({ length: MAX_POINTS }, (_, n) => ({ name: `${n + 1}点${n === 0 ? "(軽い)" : n === MAX_POINTS - 1 ? "(重い)" : ""}`, value: n + 1 })),
    },
  ],
};

// 右クリック → アプリ: type 2 はメンバー、type 3 はメッセージ
export const USER_MENU = "警告する";
export const MESSAGE_MENU = "このメッセージで警告";
export const commands = [
  { ...mod, type: 2, name: USER_MENU },
  { ...mod, type: 3, name: MESSAGE_MENU },
];

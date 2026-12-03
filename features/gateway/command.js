// /gateway カテゴリのコマンド定義(scripts/register-commands.mjs が集めて登録する)
import { base } from "../../lib/command.js";

export const command = {
  ...base,
  name: "gateway",
  description: "Gateway(Render)との接続確認",
  options: [{ type: 1, name: "check", description: "WorkerとRenderの設定・接続を確認します" }],
};

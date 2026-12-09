// 認証のコマンド: 右クリック(アプリ)メニューの「再認証させる」だけ(設定は /secure panel)
// 表示するのは「サーバーの管理」を持つ人(lib/command.js の base)
import { base } from "../../lib/command.js";

export const REVERIFY_MENU = "再認証させる";
export const commands = [{ ...base, type: 2, name: REVERIFY_MENU }];

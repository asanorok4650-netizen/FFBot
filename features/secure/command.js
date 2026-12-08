// /secure カテゴリのコマンド定義(scripts/register-commands.mjs が集めて登録する)
// BAN・ロックダウンなどを扱うので、「管理者」権限(1<<3)を持つ人だけに表示する。設定はすべて編集パネルで行う
import { base } from "../../lib/command.js";

export const command = {
  ...base,
  name: "secure",
  description: "サーバーのセキュリティ設定",
  default_member_permissions: "8",
  options: [
    { type: 1, name: "panel", description: "セキュリティ設定の一覧を開きます(各モジュールの導入・編集)" },
    { type: 1, name: "ticket", description: "チケット(お問い合わせ)の編集パネルを開きます" },
    { type: 1, name: "verify", description: "認証(参加時の未認証ロール・認証パネル)の編集パネルを開きます" },
    { type: 1, name: "lockdown", description: "ロックダウン(緊急時に送信などを一括で停止・復元)のパネルを開きます" },
    { type: 1, name: "honeypot", description: "ハニーポット(書き込んだ人を自動で処分するチャンネル)の編集パネルを開きます" },
    { type: 1, name: "permscan", description: "権限スキャン(高度な権限を持つロールの確認・権限を外す)のパネルを開きます" },
    { type: 1, name: "botgroup", description: "Botグループ(bot全員に共通のBotロールを自動で付ける)の編集パネルを開きます" },
  ],
};

// 機能(カテゴリ)の一覧。新しい機能は features/<名前>/ を作って、ここに1行足すだけ。
// 各機能は次を export する:
//   command          スラッシュコマンドの定義(登録用)
//   handleCommand    スラッシュコマンドの処理 (i, env, ctx)
//   prefix           (任意) ボタン・モーダルの custom_id の先頭
//   handleComponent  (任意) ボタン・モーダルの処理 (i, env, ctx)
//   scheduled        (任意) 毎分のcronで呼ばれる処理 (env)
import * as bump from "./bump/index.js";
import * as ticket from "./ticket/index.js";

export const features = [bump, ticket];

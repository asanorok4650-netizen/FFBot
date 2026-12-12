// /poll の定義。誰でも見えるようにする(作れる人は /poll settings でサーバーの管理者が決め、コードで確かめる)
import { RESULTS } from "./core.js";

export const command = {
  name: "poll",
  description: "リアクションで投票する",
  contexts: [0],
  integration_types: [0],
  options: [
    {
      type: 1,
      name: "create",
      description: "投票を作る(質問と選択肢は次の画面で入力)",
      options: [
        { type: 4, name: "max", description: "1人が選べる数(既定 1。最後に付けたこの数のリアクションが票になる)", min_value: 1, max_value: 20 },
        { type: 3, name: "deadline", description: "締め切り(例: 30m / 3h / 2d / 12/24 21:00。省略すると締め切りなし)", max_length: 30 },
        { type: 3, name: "results", description: "結果の表示(既定: 集計中も表示)", choices: Object.entries(RESULTS).map(([value, name]) => ({ name, value })) },
        { type: 8, name: "voters", description: "投票できるロール(省略すると全員)" },
        { type: 9, name: "notify", description: "締め切ったときにメンションする人・ロール(省略すると作成者)" },
        { type: 5, name: "strip", description: "選択肢以外のリアクションを外す(既定: はい)" },
      ],
    },
    { type: 1, name: "settings", description: "投票を作れる人を決める(「サーバーの管理」を持つ人だけ)" },
  ],
};

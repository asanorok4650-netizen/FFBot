// 掲示板botの設定。追加はここに足すだけ。別チャンネルなら channelId: "..." を指定
// cmd: 通知に添えるコマンドメンション(</コマンド名:コマンドID>)。未設定なら添えない
export const BOARDS = [
  { key: "dissoku", name: "ディス速", botId: "761562078095867916", keyword: "アップしたよ", cooldownMs: 2 * 3600_000, cmd: "</up:1363739182672904354>" },
  { key: "dcafe", name: "DCafe", botId: "850493201064132659", keyword: "表示順位を上げました", cooldownMs: 2 * 3600_000, cmd: "</up:980136954169536525>" },
  { key: "disboard", name: "DISBOARD", botId: "302050872383242240", keyword: "表示順をアップしたよ", cooldownMs: 2 * 3600_000, cmd: "</bump:947088344167366698>" },
];

// 通知の埋め込みに使う画像(公開されたhttps URL)
export const IMGS = [
  "https://cdn.jsdelivr.net/gh/asanorok4650-netizen/images@main/IMG_0824.jpeg",
  "https://cdn.jsdelivr.net/gh/asanorok4650-netizen/images@main/IMG_0878.gif",
  "https://cdn.jsdelivr.net/gh/asanorok4650-netizen/images@main/IMG_0877.gif",
  "https://cdn.jsdelivr.net/gh/asanorok4650-netizen/images@main/20240618_214510.jpeg",
  "https://cdn.jsdelivr.net/gh/asanorok4650-netizen/images@main/IMG_0880.jpeg",
  "https://cdn.jsdelivr.net/gh/asanorok4650-netizen/images@main/IMG_4368.jpeg",
  "https://cdn.jsdelivr.net/gh/asanorok4650-netizen/images@main/20260712_192419.jpeg",
  "https://cdn.jsdelivr.net/gh/asanorok4650-netizen/images@main/1.png",
  "https://cdn.jsdelivr.net/gh/asanorok4650-netizen/images@main/IMG_0102.png",
  "https://cdn.jsdelivr.net/gh/asanorok4650-netizen/images@main/IMG_0235.jpeg",
  "https://cdn.jsdelivr.net/gh/asanorok4650-netizen/images@main/IMG_0907.gif",
];

// 監視するチャンネル(ボードごとの指定がなければ環境変数のCHANNEL_ID)
export const chOf = (b, env) => b.channelId ?? env.CHANNEL_ID;

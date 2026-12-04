// 絵文字の扱い。スラッシュコマンドの入力(🔴 または <:name:id>)と、Gatewayのイベント({ id, name })を、同じキーに揃える
const CUSTOM = /^<a?:(\w+):(\d+)>$/;
// 異体字セレクタ(U+FE0F)の有無でキーがずれないよう、照合用のキーからは外す
const stripVS = (s) => s.replace(/\uFE0F/g, "");

// 入力された絵文字を { key(照合用), label(表示用), api(リアクションAPIのパス用) } にする。絵文字として読めなければ null
export function parseEmoji(input) {
  const s = String(input ?? "").trim();
  const c = s.match(CUSTOM);
  if (c) return { key: c[2], label: s, api: `${c[1]}:${c[2]}` };
  if (!s || s.length > 32 || /\s/.test(s)) return null;
  if (!/\p{Extended_Pictographic}|\p{Regional_Indicator}|[0-9#*]\uFE0F?\u20E3/u.test(s)) return null;
  return { key: stripVS(s), label: s, api: encodeURIComponent(s) };
}

// Gatewayのイベントの emoji({ id, name })から照合用のキーを作る(カスタム絵文字はID、通常の絵文字は文字)
export const emojiKeyOf = (e) => e?.id ?? stripVS(e?.name ?? "");

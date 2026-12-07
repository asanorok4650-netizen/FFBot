// 編集パネル・モーダルで使う小さな部品(ticket・verify などで共通)

export const str = (v) => String(v ?? "").trim();
export const colorOf = (s) => {
  const n = parseInt(String(s).replace("#", ""), 16);
  return Number.isNaN(n) ? 0x5865f2 : n & 0xffffff;
};

// モーダル用の部品(Label で包む形式)
export const label = (text, component) => ({ type: 18, label: text, component });
export const textInput = (id, { style = 1, value, required = true, max } = {}) => ({
  type: 4,
  custom_id: id,
  style,
  required,
  ...(value ? { value } : {}),
  ...(max ? { max_length: max } : {}),
});

// 送信されたモーダルの値を { custom_id: 値 } にする(ファイルは添付IDの配列)
export function modalValues(i) {
  const out = {};
  for (const row of i.data.components ?? []) {
    const c = row.component ?? row.components?.[0];
    if (c) out[c.custom_id] = c.values ?? c.value;
  }
  return out;
}

// 埋め込みの見た目(タイトル・説明・色・ボタンの文字・画像URL)を編集するモーダル。p は { title, description, color, button, image }
export const appearanceModal = (custom_id, title, p) => ({
  type: 9,
  data: {
    custom_id,
    title,
    components: [
      label("タイトル", textInput("title", { value: p.title, max: 256 })),
      label("説明文", textInput("description", { style: 2, value: p.description, max: 1000 })),
      label("色(例 #5865F2)", textInput("color", { value: p.color, max: 7 })),
      label("ボタンの文字", textInput("button", { value: p.button, max: 80 })),
      label("画像URL(任意)", textInput("image", { value: p.image, required: false, max: 500 })),
    ],
  },
});
// appearanceModal の送信値 → { title, description, color, button, image }
export function appearanceOf(i) {
  const m = modalValues(i);
  const image = str(m.image);
  return { title: str(m.title), description: str(m.description), color: str(m.color), button: str(m.button), image: image.startsWith("http") ? image : "" };
}

// 編集パネルの下に出す結果・注意書きの埋め込み(⚠️ / ❌ を含むと赤、それ以外は緑)
export const noteEmbed = (note) =>
  note ? [{ description: note.slice(0, 1000), color: note.includes("⚠️") || note.includes("❌") ? 0xed4245 : 0x57f287 }] : [];

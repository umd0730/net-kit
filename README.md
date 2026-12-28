# アプリ名

```bash
npm install
npm run dev     # 画面を開く
npm run catalog # 部品の見本を開く
npm run check   # 型、ビルド、デザインシステムとAIスロップの検査（Chrome か Edge を使う）
npm run review  # 画面を撮り、別のAIによる審査を始める
npm run verify  # 検査と、審査の記録がそろっているかを確かめる
```

`src/` にはアプリの画面だけを置く。最初は空の画面 `src/home.tsx` が1つあり、構成ごと作り直して始める。画面を足したら `src/main.tsx` の一覧に1行足す。
部品、見本、文書、検査、審査の記録は `design/` にまとまっている。考え方は `design/DESIGN.md`、部品は `design/COMPONENT_SPEC.md` から探す。

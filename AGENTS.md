# AGENTS.md

業務アプリに共通するデザインシステム。新しいアプリも、作り直すアプリも、ここから始める。

## このリポジトリを直すとき

- 文書には、普遍的な考え方、構造、見本を書く。細かな禁止事項は `design/scripts/audit-ui.mjs` に入れて機械で調べる
- 部品を足す、変えるときは、`design/catalog/samples` の見本と `design/COMPONENT_SPEC.md` の表も同時に直す
- `src/apps/{plc,design,exec}` は、部品を組み合わせた参考例。部品は参考例に依存させず、参考例はアプリに入れない
- `src/` はアプリの画面だけ。部品は `design/ui`、見本は `design/catalog`。画面まるごとの見本は置かない。どのアプリも同じ形になってしまうため
- `design/starter/` は新しいアプリに入るファイル。`npm run new` で作ったアプリの `npm run check` が通ることを確かめる
- 一番上には、ツールがそこに置くことを求めるファイルだけを置く。ほかは `design/` に入れる
- 画面を見て判断できることは文書へ、機械で判定できることは `design/scripts/audit-*.mjs` へ入れる。AIスロップの規則を変えたら、`design/scripts/slop-bad.html` と `slop-good.html` も直す

## 終える前に

画面を作った、直したときは、AI自身がここまで済ませてから終える。終えようとすると `design/scripts/stop-gate.mjs` が確かめ、残っていれば差し戻す。

1. `npm run check` を通す
2. `npm run review` で画面を撮る。開いて初めて見える面（詳細、ダイアログ、メニュー）を足したら、開き方を `design/review.config.mjs` に書く
3. 審査役 `ui-reviewer` を呼び、表示された画面の id だけを渡す。自分では採点せず、意図も説明しない
4. `npm run review:record` で記録する。不適合は直し、2 へ戻る。3回で残ったものは、画像を見せて利用者に判断を求める
5. `npm run verify` が通ったら、審査の結果、「次に直すこと」、残した `ui-original` の理由を報告する

`npm run review:accept` は、利用者が認めると言ったときだけ使う。`design/review/` の記録とフックの設定を、検査を通すために書き換えない。

## 約束

- 画面の文言、説明、コミットメッセージは日本語。コードの識別子は英語
- コミットの件名は `feat: 〜できるようにする` の形。1文で説明できる単位に分ける

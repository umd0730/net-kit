# AGENTS.md

## 画面を作る、直すとき

1. `design/DESIGN.md` を読み、利用者が最初に知りたいことと、その場で変えるものを書き出す
2. 構成を2つ以上考えて選ぶ。枠も主役の形も自由に決めてよい。よくある管理画面の形から始めない。現場に掲示する画面は `design/ANDON_SPEC.md` に従う
3. 主役を作り、周りの操作は `design/COMPONENT_SPEC.md` の表から部品を選んで、`design/catalog/samples` の見本を写す
4. ボタンや入力欄などの基本の部品を自作するときも、承認は要らない。理由を `ui-original:` で1文残す
5. 一度見直し、隠しても仕事が進む言葉、囲み、色を外す（`design/DESIGN.md` の「引き算」）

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
- 色、余白、寸法は `design/ui/styles/tokens.css` の名前を使う
- 同じ作り方を2か所目で使うときは、`design/ui` の部品にし、`design/catalog/samples` に見本を足す
- 画面は `src/` に作り、`src/main.tsx` の一覧に1行ずつ登録する

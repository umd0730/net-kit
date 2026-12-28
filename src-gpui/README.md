# Net-Kit GPUI 版

既存の Rust コアを GPUI のネイティブ画面から呼び出す。管理台帳、常時監視、Ping、ARP探索、IP重複調査、ポート確認、パケットキャプチャ、通信テスト、MACアドレス検索、IP設定、ネットワーク情報を左の一覧から開ける。

## 起動

リポジトリのルートで実行する。Rust 1.95 以降が必要。

```sh
cargo run --release --locked --manifest-path src-gpui/Cargo.toml
```

Windows では Rust の MSVC ツールチェーンと Visual Studio Build Tools の C++ が必要。通信の取得と NIC の制御は既存の Windows 実装を使う。Npcap の有無と管理者の承認は、キャプチャの開始時に従来と同じ条件で判定する。

Linux では開発用に X11、Vulkan または OpenGL、Fontconfig、XKB の開発ライブラリが必要。台帳、MAC検索、画面表示などを確認できる。Windows 専用の NIC 調査と設定は Windows 上で使う。

Windows の標準の保存先は `%LOCALAPPDATA%\jp.netkit.desktop.native\net-kit.db`。既存の台帳を引き継ぐには、両アプリを閉じてから旧版の `net-kit.db` を新しい保存先へコピーする。コピー先に台帳がある場合は、上書き前に控えを残す。別の保存先を使うには `--data-dir` を指定する。排他制御に対応した版どうしは、同じ保存先で同時に起動できない。

```sh
cargo run --release --locked --manifest-path src-gpui/Cargo.toml -- --data-dir ./net-kit-test-data
```

この版の画面は台帳の詳細ペイン、調査ごとの結果表、キャプチャの200件ずつの一覧を使う。同時に持てる実行結果は各調査画面につき1件、キャプチャと通信セッションはアプリ全体で各1件。

## 画面を直すとき

- 色、余白、寸法は `design/ui/styles/tokens.css` の名前を使う。`build.rs` が読み取って `src/tokens.rs` の定数を作るので、値を二重に持たない
- 表、入力欄、ボタン、詳細の枠は `src/ui.rs` の部品を使う。表は矢印、PageUp、PageDown、Home、End で行を移り、Enter で開く。Esc で詳細を閉じ、Ctrl+Z と Ctrl+Y で台帳、監視、IP設定の変更を戻す
- `npm run review` は、11画面を見本のデータで開いて画像を撮る。撮る場面は `src/review.rs` に足す。Linux で Xvfb、ImageMagick、日本語フォントが要る。見本のデータは `review` の機能を付けて組み立てたときだけ入る

## 動作速度の計測

Linux の同一 X11 ディスプレイ上で、`main` のフロントエンドと GPUI のリリースビルドを順番に実行する。別チェックアウトを基準にするときは `NETKIT_MAIN` にそのディレクトリを指定する。基準のチェックアウトに `npm ci` 済みの状態で、以下を実行する。

```sh
cargo build --release --locked --manifest-path src-gpui/Cargo.toml
node src-gpui/bench/compare.mjs ./net-kit-benchmark.json
```

`BROWSER_PATH` で Chromium、`NETKIT_REPEATS` で計測回数を指定できる。ベンチマークは専用の X11 ディスプレイで実行する。Chromium 用に試行ごとの一時プロファイルを作り、測定後に片付ける。

[今回の比較結果](bench/RESULTS.md)と[生データ](bench/results-linux.json)。

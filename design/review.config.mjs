// AIの審査と画面の監査の設定。states には、開いて初めて見える面の開き方を画面ごとに書く
// ブラウザで開くと見本の応答（src/lib/demo.ts）で動く。実際の通信や設定の変更は起きない
const press = (name) => (page) => page.getByRole("button", { name }).first().click()
/** 宛先を入れて始め、結果がそろうまで待つ */
const run = (button, target, ms = 3000) => async (page) => {
  if (target) { await page.getByLabel("宛先", { exact: true }).fill(target); await page.keyboard.press("Enter") }
  await press(button)(page)
  await page.waitForTimeout(ms)
}
const TARGETS = "192.168.3.18, 192.168.3.39, 192.168.3.51-53, 192.168.3.110, 192.168.3.120-122"

export default {
  states: {
    ledger: {
      機器を選ぶ: async (page) => { for (const i of [2, 3]) await page.getByRole("checkbox").nth(i).click() },
      CSVを取り込む: press("CSVを取り込む"),
      設備を追加: press("設備を追加"),
      NICの切り替え: press(/^調査に使うNIC/),
    },
    monitor: {
      詳細を開く: press(/^入庫 バーコードリーダー/),
      監視を追加: press("監視を追加"),
      通信断の記録: (page) => page.getByRole("tab", { name: "通信断の記録" }).click(),
    },
    ping: { 結果: run("送信を開始", TARGETS, 4500), 台帳から選ぶ: press("台帳から選ぶ") },
    arp: { 結果: run("探索を開始", null, 2500), 登録する機器を選ぶ: async (page) => { await run("探索を開始", null, 2500)(page); await page.getByRole("checkbox").nth(1).click() } },
    duplicate: { 結果: run("調査を開始", null, 5000) },
    ports: { 結果: run("確認を開始", TARGETS), よく使うポート: press("よく使うポート") },
    capture: { 取得中: run("取得を開始", null, 1500), 台帳から選ぶ: press("台帳から選ぶ"), パケットの詳細: async (page) => { await run("取得を開始", null, 1500)(page); await page.getByRole("row").nth(3).click(); await page.waitForTimeout(400) } },
    comm: { "2台の待受": async (page) => { await page.getByRole("radio", { name: "TCP待受" }).click(); await page.getByLabel("待ち受けるポート").fill("5001"); await press("待ち受けを開始")(page); await page.waitForTimeout(600); await page.setViewportSize({ width: 960, height: 864 }) }, TCP待受: async (page) => { await page.getByRole("radio", { name: "TCP待受" }).click(); await page.getByLabel("待ち受けるポート").fill("5000"); await press("待ち受けを開始")(page); await page.waitForTimeout(600) }, 台帳から選ぶ: press("台帳から選ぶ"), 送受信: async (page) => { await page.getByLabel("相手のIPアドレス").fill("192.168.3.51"); await press("接続を開始")(page); await page.waitForTimeout(600); await page.getByLabel("送るデータ").fill("<STX>READ<ETX>"); await page.keyboard.press("Enter"); await page.waitForTimeout(300) } },
    mac: { 結果: async (page) => { await page.getByLabel("MACアドレス", { exact: true }).fill("28:e9:8e:01:20:3a\n0001fc\n9A-3F-11-20-C8-01\n12-34"); await page.waitForTimeout(300) } },
    ip: {
      設定を呼び出す: press(/^充填機 調整用/),
      適用の確認: async (page) => { await press(/^充填機 調整用/)(page); await press("IP設定を適用")(page) },
      変更の履歴: (page) => page.getByRole("tab", { name: "変更の履歴" }).click(),
      設定を登録: press("設定を登録"),
    },
    nic: { 詳細を開く: async (page) => { await page.waitForTimeout(4500); await page.getByRole("gridcell", { name: "イーサネット", exact: true }).click() } },
  },
  /** ネイティブ版（src-gpui/src）の画面と、そのファイル。撮る場面は src-gpui/src/review.rs に書く */
  native: {
    ledger: "device.rs",
    monitor: "network.rs",
    ping: "network.rs",
    arp: "network.rs",
    duplicate: "network.rs",
    ports: "network.rs",
    capture: "tools.rs",
    comm: "tools.rs",
    mac: "device.rs",
    ip: "network.rs",
    nic: "network.rs",
  },
  /** 審査しない画面と、その理由 */
  skip: {},
}

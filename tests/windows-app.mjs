// インストールした Net-Kit を実際に起動し、画面から操作して確かめる。
// IP設定を変える試験を含むので、試験用の NIC（vEthernet (netkit-test)）がある使い捨ての Windows だけで動かす
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { mkdirSync } from "node:fs"
import { createServer } from "node:net"
import { join } from "node:path"
import { chromium } from "playwright-core"

const exe = join(process.env.NETKIT_DIR, "net-kit.exe"), PORT = 9333, TEST_NIC = "vEthernet (netkit-test)"
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
mkdirSync("test-results", { recursive: true })

async function launch() {
  const app = spawn(exe, [], { stdio: "inherit", env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` } })
  const closed = new Promise((r) => app.once("exit", r))
  for (let i = 0; ; i++) {
    try {
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`), page = browser.contexts()[0].pages()[0]
      page.on("pageerror", (e) => console.log("画面のエラー:", e.message))
      page.setDefaultTimeout(20_000)
      await page.getByRole("heading", { name: "管理台帳", level: 1 }).waitFor()
      return { app, page, browser, closed }
    } catch (e) { if (i > 40) throw e; await wait(1000) }
  }
}
// 1つ失敗しても残りを続け、最後にまとめて知らせる
let at = 0, failed = 0
async function step(page, name, run) {
  const begun = Date.now()
  try { await run(); console.log(`OK  ${name}  ${((Date.now() - begun) / 1000).toFixed(1)}秒`) }
  catch (e) {
    failed++; console.log(`NG  ${name}\n${e.message}\n${await page.locator("body").ariaSnapshot().catch(() => "")}`)
    await page.keyboard.press("Escape").catch(() => {})
  }
  await page.screenshot({ path: `test-results/${++at}-${name}.png` }).catch(() => {})
}
const open = async (page, id) => { await page.evaluate((h) => { location.hash = h }, id); await wait(400) }
const press = (page, name) => page.getByRole("button", { name, exact: true }).click()
const call = (page, cmd, args = {}) => page.evaluate(([c, a]) => window.__TAURI_INTERNALS__.invoke(c, a), [cmd, args])
const target = async (page, ip, label = "宛先") => { const box = page.getByLabel(label, { exact: true }); await box.click(); while (await box.evaluate((e) => !!e.parentElement.querySelector("button"))) await box.press("Backspace"); await box.fill(ip); await box.press("Enter") }

let { app, page, browser, closed } = await launch()
const nics = await call(page, "nics"), nic = nics.find((n) => n.up && n.gateways.length), test = nics.find((n) => n.name === TEST_NIC), ip = nic.addresses[0].ip
assert(test, "試験用の NIC がない")
console.log(`調査に使う NIC: ${nic.name} ${ip}　アプリの情報:`, await call(page, "app_info"))

// 受け取ったデータをそのまま返す相手
const echo = createServer((s) => { s.on("data", (d) => s.write(d)); s.on("error", () => {}) })
await new Promise((r) => echo.listen(0, ip, r))
const port = echo.address().port

try {
  await step(page, "調査に使うNICを選ぶ", async () => {
    await page.getByRole("button", { name: /^調査に使うNIC/ }).click()
    await page.getByRole("group", { name: "調査に使うNIC" }).getByRole("button", { name: nic.name }).click()
    await page.getByRole("button", { name: `調査に使うNIC ${nic.name}` }).waitFor()
  })
  await step(page, "台帳に機器を登録する", async () => {
    await press(page, "機器を追加")
    await page.waitForFunction(() => document.activeElement?.tagName === "INPUT")
    await page.keyboard.type("試験用の機器"); await page.keyboard.press("Tab"); await page.keyboard.type(ip); await page.keyboard.press("Enter")
    await wait(800)
    const { devices } = await call(page, "ledger_load")
    assert.equal(devices.find((d) => d.name === "試験用の機器")?.ip, ip)
  })
  await step(page, "台帳からPingを送る", async () => {
    await page.getByRole("row", { name: /試験用の機器/ }).getByRole("checkbox").click()
    await page.getByRole("toolbar").getByRole("button", { name: "Ping" }).click()
    await page.getByText("1 / 1件が応答").waitFor()
    await page.getByRole("gridcell", { name: "試験用の機器", exact: true }).waitFor()
  })
  await step(page, "ポートを確認する", async () => {
    await open(page, "ports"); await target(page, ip)
    await page.getByLabel("TCPポート", { exact: true }).fill(String(port)); await page.keyboard.press("Enter")
    await press(page, "確認を開始")
    await page.getByLabel("開いている", { exact: true }).first().waitFor()
  })
  await step(page, "ARPで探す", async () => {
    await open(page, "arp"); await target(page, nic.gateways[0], "調べる範囲"); await press(page, "探索を開始")
    await page.getByText("1件のアドレスを調べ、1台が応答").waitFor()
  })
  await step(page, "TCPで送受信する", async () => {
    await open(page, "comm")
    await page.getByLabel("相手のIPアドレス").fill(ip); await page.getByLabel("相手のポート").fill(String(port)); await press(page, "接続を開始")
    await page.getByText("接続 1件").waitFor()
    await page.getByLabel("送るデータ").fill("<STX>試験<ETX>"); await page.keyboard.press("Enter")
    await page.getByRole("log").getByText("<STX>試験<ETX><CR><LF>").nth(1).waitFor()
    await press(page, "切断"); await page.getByText("通信を終えました").waitFor()
  })
  await step(page, "パケットを取得する", async () => {
    await open(page, "capture"); await page.getByRole("radio", { name: "ICMP" }).click(); await press(page, "取得を開始")
    for (let i = 0; i < 4; i++) { try { execFileSync("ping", ["-n", "1", "-S", ip, nic.gateways[0]]) } catch { /* 返事がなくても、送った分は取れる */ } }
    await page.getByRole("row", { name: /ICMP/ }).first().click()
    await page.getByRole("region", { name: "パケットの詳細" }).getByText("IPv4").first().waitFor()
    await press(page, "停止"); await page.getByText("停止", { exact: true }).last().waitFor()
  })
  await step(page, "IP設定を変え、前の設定に戻す", async () => {
    await open(page, `ip.${test.guid}`)
    const read = async () => (await call(page, "nics")).find((n) => n.guid === test.guid).config, before = await read()
    await page.getByRole("radio", { name: "固定" }).click()
    await page.getByLabel("IPアドレス", { exact: true }).fill("192.168.77.10"); await page.getByLabel("サブネットマスク").fill("24")
    await press(page, "IP設定を適用"); await press(page, `「${TEST_NIC}」に適用`)
    await page.getByText(`「${TEST_NIC}」のIP設定を適用しました`).waitFor({ timeout: 60_000 })
    assert.deepEqual((await read()).addresses, [{ ip: "192.168.77.10", prefix: 24 }])
    await page.getByRole("tab", { name: "変更の履歴" }).click(); await page.getByRole("button", { name: /を呼び出す$/ }).first().click()
    await press(page, "IP設定を適用"); await press(page, `「${TEST_NIC}」に適用`)
    await page.getByRole("dialog").waitFor({ state: "detached", timeout: 60_000 })
    assert.equal((await read()).dhcp, before.dhcp)
  })
  await step(page, "監視を始める", async () => {
    await open(page, "monitor"); await press(page, "監視を追加"); await target(page, ip); await press(page, "監視を始める")
    await page.getByText(/^[\d.]+ ms$/).first().waitFor()
  })
  await step(page, "ネットワーク情報を見る", async () => { await open(page, "nic"); await page.getByRole("gridcell", { name: nic.name, exact: true }).waitFor(); await wait(4500) })
  await step(page, "閉じる前に確かめる", async () => {
    execFileSync("powershell", ["-NoProfile", "-Command", "(Get-Process net-kit | Where-Object MainWindowHandle -ne 0).CloseMainWindow()"])
    await page.getByRole("dialog", { name: "Net-Kitを終了" }).waitFor()
  })
  await press(page, "止めて終了").catch(() => {})
  assert.equal(await Promise.race([closed, wait(15_000).then(() => "終了しない")]), 0)
  await browser.close().catch(() => {})

  ;({ app, page, browser, closed } = await launch())
  await step(page, "次の起動で続きから始まる", async () => {
    await page.getByRole("gridcell", { name: "試験用の機器", exact: true }).waitFor()
    await open(page, "monitor"); await page.getByText(/^[\d.]+ ms$/).first().waitFor()
  })
  console.log(failed ? `${failed}件が失敗` : "すべて通過")
} finally { app.kill(); echo.close() }
process.exit(failed ? 1 : 0)

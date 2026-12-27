// AIの審査と画面の監査の設定。states には、開いて初めて見える面の開き方を画面ごとに書く
// 送信や保存など、データが変わる操作は書かない
const cell = (page, at) => page.locator(`[data-cell="${at}"]`)

export default {
  states: {
    "plc-status": {
      停止理由を開く: (page) => page.locator("button.bg-state-stop:visible").first().click(),
      停止の記録: (page) => page.getByRole("tab", { name: "停止の記録" }).click(),
    },
    "plc-tags": {
      変更の一覧: async (page) => {
        await cell(page, "0-0").click()
        await page.keyboard.press("Enter")
        await page.keyboard.press("Control+a")
        await page.keyboard.type("加圧力 右")
        await page.keyboard.press("Enter")
        await page.getByRole("button", { name: /^変更/ }).click()
      },
      絞り込み: (page) => page.keyboard.press("f"),
    },
    "design-parts": {
      行を選ぶ: (page) => page.locator("[data-row]").first().getByRole("checkbox").click({ force: true }),
      納期の表示: (page) => page.getByRole("tab", { name: "納期" }).click(),
      見積の依頼: async (page) => {
        await page.locator("[data-row]").first().getByRole("checkbox").click({ force: true })
        await page.getByRole("toolbar").getByRole("button", { name: /見積/ }).click()
      },
    },
    "exec-projects": {
      詳細を開く: (page) => page.evaluate(() => { location.hash = "exec-projects.26-041" }),
      分布の表示: (page) => page.getByRole("tab", { name: "分布" }).click(),
      幅1280で分布と詳細: async (page) => {
        await page.setViewportSize({ width: 1280, height: 720 })
        await page.getByRole("tab", { name: "分布" }).click()
        await page.evaluate(() => { location.hash = "exec-projects.26-041" })
      },
    },
  },
  /** 審査しない画面と、その理由 */
  skip: {
    "catalog-controls": "部品の見本",
    "catalog-inputs": "部品の見本",
    "catalog-info": "部品の見本",
    "catalog-display": "部品の見本",
    "catalog-andon": "部品の見本",
    "catalog-screen": "部品の見本",
  },
}

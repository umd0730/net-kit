// AIの審査と画面の監査の設定。states には、開いて初めて見える面の開き方を画面ごとに書く
// 送信や保存など、データが変わる操作は書かない。例:
//   states: { orders: { 詳細を開く: (page) => page.getByRole("button", { name: "詳細" }).first().click() } }
export default {
  states: {},
  /** 審査しない画面と、その理由 */
  skip: {},
}

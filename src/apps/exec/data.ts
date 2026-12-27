// モック用の架空データ。単位は百万円。全社の値は部門の合計から求め、画面間で食い違わないようにする
export type Metric = "orders" | "sales" | "gross" | "profit"
export const metrics: { key: Metric; name: string }[] = [
  { key: "orders", name: "受注高" }, { key: "sales", name: "売上高" }, { key: "gross", name: "売上総利益" }, { key: "profit", name: "営業利益" },
]
/** 4月始まり */
export const months = [4, 5, 6, 7, 8, 9, 10, 11, 12, 1, 2, 3].map((m) => ({ label: `${m}月`, value: `${m >= 4 ? 2026 : 2027}/${String(m).padStart(2, "0")}` }))
/** 実績が確定している最後の月 */
export const LATEST = 7

const season = [0.9, 0.92, 1.02, 0.98, 0.88, 1.12, 1, 1.02, 1.05, 0.93, 1, 1.18]
const wobble = (seed: number, i: number) => Math.sin(seed * 12.9 + i * 4.1) * 0.6 + Math.sin(seed * 3.7 + i * 1.7) * 0.4

interface Division { name: string; base: Record<Metric, number>; trend: number; latest: Record<Metric, number>; reasons: Partial<Record<number, string>> }
const divisions: Division[] = [
  { name: "自動車部品事業部", base: { orders: 860, sales: 840, gross: 176, profit: 71 }, trend: -0.01, latest: { orders: 0.97, sales: 0.93, gross: 0.8, profit: 0.52 },
    reasons: { 7: "アルミ材の値上がりを価格へ転嫁できていない。主要顧客2社の生産調整で、11月後半の出荷が約5,200台減った。", 6: "金型修理の外注費が計画を上回った。" } },
  { name: "産業機械事業部", base: { orders: 620, sales: 560, gross: 151, profit: 58 }, trend: 0.03, latest: { orders: 1.21, sales: 1.04, gross: 1.06, profit: 1.12 },
    reasons: { 7: "搬送設備の大型案件を受注し、検収も予定どおり完了した。", 6: "検収が1件、11月にずれた。" } },
  { name: "電子デバイス事業部", base: { orders: 410, sales: 395, gross: 98, profit: 34 }, trend: 0, latest: { orders: 0.91, sales: 0.98, gross: 0.96, profit: 0.9 },
    reasons: { 7: "在庫調整の影響で受注が弱い。", 6: "為替の影響で仕入れ価格が下がった。" } },
  { name: "保守・サービス部", base: { orders: 180, sales: 172, gross: 69, profit: 31 }, trend: 0.02, latest: { orders: 1.05, sales: 1.03, gross: 1.04, profit: 1.07 }, reasons: { 7: "点検契約の更新が計画を上回った。" } },
]

export interface Triple { actual: number | null; budget: number; previous: number }
export const byDivision = divisions.map((d, s) => ({
  name: d.name,
  reasons: d.reasons,
  values: Object.fromEntries(metrics.map(({ key }, k) => [key, season.map((q, i): Triple => {
    const budget = Math.round(d.base[key] * q)
    const swing = key === "profit" ? 0.12 : key === "gross" ? 0.06 : 0.035
    const rate = i === LATEST ? d.latest[key] : 1 + d.trend + wobble(s * 4 + k + 1, i) * swing
    return { budget, actual: i > LATEST ? null : Math.round(budget * rate), previous: Math.round(budget * (0.95 + wobble(s + k * 5 + 9, i) * swing)) }
  })])) as Record<Metric, Triple[]>,
}))

const add = (list: Triple[]): Triple => list.reduce((a, b) => ({ actual: a.actual === null || b.actual === null ? null : a.actual + b.actual, budget: a.budget + b.budget, previous: a.previous + b.previous }), { actual: 0, budget: 0, previous: 0 })
export const total = Object.fromEntries(metrics.map(({ key }) => [key, months.map((_, i) => add(byDivision.map((d) => d.values[key][i])))])) as Record<Metric, Triple[]>
/** 期間の合計。両端の月を含む */
export const aggregate = (list: Triple[], [from, to]: [number, number]) => add(list.slice(from, to + 1))

export interface Project {
  id: string; name: string; customer: string; amount: number; due: string; owner: string
  costs: { name: string; plan: number; forecast: number }[]
  comments: { date: string; author: string; text: string }[]
}
const j = (id: string, name: string, customer: string, amount: number, due: string, owner: string, costs: number[][], comments: [string, string, string][] = []): Project => ({
  id, name, customer, amount, due, owner,
  costs: ["材料費", "外注費", "労務費", "経費"].map((n, i) => ({ name: n, plan: costs[i][0], forecast: costs[i][1] })),
  comments: comments.map(([date, author, text]) => ({ date, author, text })),
})
export const projects: Project[] = [
  j("26-041", "ドアパネル自動搬送・圧入ライン一式（既設ライン改造および安全柵更新を含む）", "青葉車体工業株式会社", 184, "2027/02/26", "佐々木", [[62, 71], [38, 52], [31, 34], [9, 9]], [["2026/12/18", "佐々木", "外注先を1社追加し、配線工事の遅れを取り戻す。追加費用は8百万円。"], ["2026/12/04", "高橋", "安全柵の仕様追加について、顧客と費用負担を協議中。"]]),
  j("26-044", "塗装前処理設備 更新", "丸山金属株式会社", 96, "2027/03/19", "高橋", [[34, 34], [18, 17], [16, 16], [5, 5]]),
  j("26-038", "リチウム電池セル検査装置 2号機", "ミナト電子株式会社", 142, "2027/01/29", "伊藤", [[48, 50], [22, 27], [30, 36], [7, 7]], [["2026/12/11", "伊藤", "検査ソフトの手直しで労務費が増える見込み。"]]),
  j("26-052", "倉庫自動化 仕分けコンベヤ", "北陸物流サービス株式会社", 78, "2027/04/16", "佐々木", [[29, 28], [14, 14], [10, 10], [4, 4]]),
  j("26-029", "サーボプレス 予防保全契約", "青葉車体工業株式会社", 24, "2027/03/31", "中村", [[4, 4], [2, 2], [8, 7], [1, 1]]),
  j("26-047", "食品包装ライン 計量機連動改造", "株式会社さくら食品 関東第一工場", 53, "2027/02/12", "伊藤", [[17, 19], [9, 9], [11, 13], [3, 3]]),
  j("26-055", "ロボット溶接セル 3台", "東央鉄構株式会社", 210, "2027/05/28", "高橋", [[88, 86], [31, 31], [34, 34], [10, 10]]),
  j("26-033", "排水処理設備 監視盤更新", "丸山金属株式会社", 18, "2027/01/22", "中村", [[6, 6], [3, 6], [4, 6], [1, 1]], [["2026/12/15", "中村", "既設配線の劣化が見つかり、引き直しが必要になった。"]]),
  j("26-058", "組立工程 作業者支援システム", "ミナト電子株式会社", 36, "2027/03/05", "伊藤", [[8, 8], [6, 5], [12, 12], [2, 2]]),
]
export const sum = (p: Project, k: "plan" | "forecast") => p.costs.reduce((s, c) => s + c[k], 0)
export const margin = (p: Project, k: "plan" | "forecast") => ((p.amount - sum(p, k)) / p.amount) * 100
/** 粗利率の見込みが計画をこのポイント以上下回ったら色を付ける */
export const ALERT = -5
export const gap = (p: Project) => margin(p, "forecast") - margin(p, "plan")

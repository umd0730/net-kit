/** 値と画面上の位置の対応 */
export function linear([d0, d1]: [number, number], [r0, r1]: [number, number]) {
  const k = (r1 - r0) / (d1 - d0 || 1)
  const f = (v: number) => r0 + (v - d0) * k
  return Object.assign(f, { invert: (p: number) => d0 + (p - r0) / k })
}

/** 1, 2, 5 の倍数の目盛り */
export function ticks(min: number, max: number, count = 4) {
  const raw = (max - min) / count || 1
  const base = 10 ** Math.floor(Math.log10(raw))
  const step = base * ([1, 2, 5, 10].find((m) => m * base >= raw) ?? 10)
  const out: number[] = []
  for (let v = Math.floor(min / step) * step; v < max + step; v += step) out.push(Number(v.toFixed(10)))
  return { values: out, digits: Math.max(0, -Math.floor(Math.log10(step))) }
}

const MIN = 60_000
const timeSteps = [10_000, 30_000, MIN, 2 * MIN, 5 * MIN, 10 * MIN, 15 * MIN, 30 * MIN, 60 * MIN, 120 * MIN, 180 * MIN, 360 * MIN]
/** 時刻の目盛り。端末の時刻で切りのよい位置に置く */
export function timeTicks(from: number, to: number, count: number) {
  const step = timeSteps.find((s) => (to - from) / s <= count) ?? timeSteps.at(-1)!
  const offset = new Date(from).getTimezoneOffset() * MIN
  const out: number[] = []
  for (let t = Math.ceil((from - offset) / step) * step + offset; t <= to; t += step) out.push(t)
  return { values: out, step }
}

const DAY = 86_400_000
/** YYYY/MM/DD と日数の相互変換。夏時間の影響を受けないよう、協定世界時の通し日数で扱う */
export const toDay = (s: string) => { const [y, m, d] = s.split("/").map(Number); return Date.UTC(y, m - 1, d) / DAY }
export const fromDay = (n: number) => { const d = new Date(Math.round(n) * DAY); return `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")}` }
export const weekday = (n: number) => (new Date(n * DAY)).getUTCDay()

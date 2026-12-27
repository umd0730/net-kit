export interface Conditions { mass: number | null; stroke: number | null; time: number | null; pressure: number | null; friction: number | null; limit: number | null; vertical: boolean }
export type NumericKey = Exclude<keyof Conditions, "vertical">

/** 入力できる範囲。外れたときだけエラー文で示す */
export const ranges: Record<NumericKey, { label: string; unit: string; min: number; max: number; /** ↑↓ とドラッグで動く刻み */ step: number }> = {
  mass: { label: "負荷質量", unit: "kg", min: 0.1, max: 2000, step: 1 },
  stroke: { label: "ストローク", unit: "mm", min: 5, max: 2000, step: 10 },
  time: { label: "移動時間", unit: "s", min: 0.1, max: 30, step: 0.1 },
  pressure: { label: "使用圧力", unit: "MPa", min: 0.1, max: 1, step: 0.05 },
  friction: { label: "摩擦係数", unit: "", min: 0, max: 1, step: 0.05 },
  limit: { label: "負荷率の上限", unit: "%", min: 10, max: 100, step: 5 },
}
export function rangeError(key: NumericKey, v: number | null) {
  const r = ranges[key]
  if (v === null) return "数値を入力"
  if (v < r.min || v > r.max) return `${r.min}〜${r.max.toLocaleString("ja-JP")}${r.unit && ` ${r.unit}`}`
}

const bores = [[32, 12], [40, 16], [50, 20], [63, 20], [80, 25], [100, 30], [125, 32]] as const
export interface Candidate { bore: number; rod: number; force: number; ratio: number; air: number; ok: boolean }

/** 全ストロークを等加速度で動かすとみなした概算。端部のクッションは含まない */
export function calculate(c: Record<NumericKey, number> & { vertical: boolean }) {
  const accel = (2 * (c.stroke / 1000)) / c.time ** 2
  const inertia = c.mass * accel
  const hold = c.mass * 9.81 * (c.vertical ? 1 : c.friction)
  const required = inertia + hold
  const candidates: Candidate[] = bores.map(([bore, rod]) => {
    const area = (Math.PI / 4) * bore ** 2, back = area - (Math.PI / 4) * rod ** 2
    const force = area * c.pressure
    const ratio = (required / force) * 100
    const air = ((area + back) * c.stroke * 1e-6 * (c.pressure + 0.1013)) / 0.1013
    return { bore, rod, force, ratio, air, ok: ratio <= c.limit }
  })
  return { accel, inertia, hold, required, candidates }
}

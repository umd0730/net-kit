import { useEffect, useState } from "react"

// モック用の架空データ。値は時刻から計算し、実機には接続しない

export interface TagDef { name: string; device: string; unit: string; digits: number; base: number; swing: number; low: number | null; high: number | null }
export interface Machine {
  id: string
  name: string
  /** 現場表示の呼び名。6文字以内。現場で呼んでいる名前にする */
  short: string
  address: string
  /** 取得周期 ms */
  cycle: number
  process: string
  tags: TagDef[]
}

const t = (name: string, device: string, unit: string, digits: number, base: number, swing: number, low: number | null, high: number | null): TagDef => ({ name, device, unit, digits, base, swing, low, high })
const kinds: Record<string, TagDef[]> = {
  press: [
    t("成形荷重", "D100", "kN", 0, 842, 14, 800, 900), t("金型温度 上", "D110", "℃", 1, 181.5, 1.8, 175, 190),
    t("金型温度 下", "D112", "℃", 1, 179.2, 1.6, 175, 190), t("サイクルタイム", "D120", "s", 1, 24.6, 0.4, null, 28), t("ショット数", "D200", "回", 0, 1284, 0, null, null),
  ],
  wash: [
    t("洗浄液温度", "D300", "℃", 1, 58.4, 1.1, 55, 65), t("循環ポンプ吐出圧力", "D304", "MPa", 2, 0.32, 0.015, 0.25, 0.4),
    t("洗浄液濃度", "D308", "%", 1, 3.1, 0.12, 2.5, 4), t("コンベヤ速度", "D320", "m/min", 1, 2.4, 0.05, null, null),
  ],
  oven: [
    t("炉内温度 入口", "ZR1000", "℃", 1, 148.7, 2.2, 140, 160), t("炉内温度 中央", "ZR1002", "℃", 1, 166.9, 1.9, 155, 168),
    t("炉内温度 出口", "ZR1004", "℃", 1, 151.3, 1.7, 140, 160), t("排気ファン電流", "ZR1010", "A", 1, 12.8, 0.4, null, 16),
  ],
  comp: [
    t("吐出圧力", "D500", "MPa", 3, 0.682, 0.012, 0.6, 0.75), t("吐出温度", "D502", "℃", 1, 86.3, 1.4, null, 100),
    t("消費電力", "D510", "kW", 1, 34.7, 2.1, null, 45), t("積算運転時間", "D520", "h", 0, 18432, 0, null, null),
  ],
}

export const initialMachines: Machine[] = [
  { id: "p1", name: "第1プレス", short: "プレス1", address: "192.168.10.21:5007", cycle: 500, process: "プレス", tags: kinds.press },
  { id: "p2", name: "第2プレス", short: "プレス2", address: "192.168.10.22:5007", cycle: 500, process: "プレス", tags: kinds.press },
  { id: "p3", name: "第3プレス", short: "プレス3", address: "192.168.10.23:5007", cycle: 500, process: "プレス", tags: kinds.press },
  { id: "w1", name: "脱脂洗浄機", short: "脱脂", address: "192.168.10.31:5007", cycle: 1000, process: "洗浄", tags: kinds.wash },
  { id: "w2", name: "塗装前処理ライン 化成皮膜槽 循環ポンプユニット", short: "化成", address: "192.168.10.32:5007", cycle: 1000, process: "洗浄", tags: kinds.wash },
  { id: "o1", name: "焼付乾燥炉 1号", short: "乾燥炉1", address: "192.168.10.41:5007", cycle: 1000, process: "乾燥", tags: kinds.oven },
  { id: "o2", name: "焼付乾燥炉 2号", short: "乾燥炉2", address: "192.168.10.42:5007", cycle: 1000, process: "乾燥", tags: kinds.oven },
  { id: "c1", name: "コンプレッサ A", short: "コンプA", address: "192.168.20.11:502", cycle: 2000, process: "圧縮空気", tags: kinds.comp },
  { id: "c2", name: "コンプレッサ B", short: "コンプB", address: "192.168.20.12:502", cycle: 2000, process: "圧縮空気", tags: kinds.comp },
  { id: "p4", name: "トランスファプレス 600t", short: "プレス4", address: "192.168.10.24:5007", cycle: 500, process: "プレス", tags: kinds.press },
  { id: "w3", name: "超音波洗浄機", short: "超音波", address: "192.168.10.33:5007", cycle: 1000, process: "洗浄", tags: kinds.wash },
  { id: "c3", name: "コンプレッサ C（夜間用）", short: "コンプC", address: "192.168.20.13:502", cycle: 2000, process: "圧縮空気", tags: kinds.comp },
]

export const seedOf = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 997, 7)

/** 時刻と項目から決まる値。速い揺らぎと、数十分かけて変わる動きを重ねる */
export function valueAt(m: Machine, tag: TagDef, ms: number) {
  if (tag.swing === 0) return tag.base + (tag.unit === "回" ? Math.floor((ms % 86_400_000) / 24_600) % 900 : 0)
  const s = ms / 1000, seed = seedOf(m.id + tag.device)
  return tag.base + tag.swing * (0.5 * Math.sin(s / 2900 + seed) + 0.2 * Math.sin(s / 47 + seed) + 0.2 * Math.sin(s / 13 + seed * 2) + 0.1 * Math.sin(s / 5.1 + seed * 3))
}
/** 設備が動いている間だけ値がある項目。温度などは止まっていても取得できる */
const onlyRunning = (tag: TagDef) => /^(?:kN|s|m\/min|A|kW)$/.test(tag.unit)

/** 画面に出す値。通信断と計画外の間は値がない */
export const reading = (m: Machine, tag: TagDef, kind: string | undefined, ms: number) =>
  !kind || kind === "lost" || kind === "off" || (kind !== "run" && onlyRunning(tag)) ? null : valueAt(m, tag, ms)

export function useClock() {
  const [clock, setClock] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setClock(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  return clock
}

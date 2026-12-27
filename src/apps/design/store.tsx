import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react"
import { useHistory, useShortcut } from "@ui/lib/hooks"
import { toDay } from "@ui/lib/scale"
import type { Conditions } from "./cylinder"

export const quotes = ["見積前", "回答待ち", "済み"] as const
export type Quote = (typeof quotes)[number]
export interface Part { id: string; unit: string; drawing: string; name: string; model: string; supplier: string; qty: number; price: number; due: string | null; /** 見積の進み具合 */ quote: Quote }

// モック用の架空データ。型式、手配先、単価は実在しない
const p = (id: string, unit: string, drawing: string, name: string, model: string, supplier: string, qty: number, price: number, due: string | null, quoted: boolean): Part => ({ id, unit, drawing, name, model, supplier, qty, price, due, quote: quoted ? "済み" : "見積前" })
const parts: Part[] = [
  p("1", "ワーク搬入ユニット", "KT-1101", "直動ガイド", "LGX25-2R-640", "東和機工", 2, 28400, "2027/01/22", true),
  p("2", "ワーク搬入ユニット", "KT-1102", "ギヤードモータ 0.4kW 減速比1/20", "GMS04-20-B", "北斗電機", 1, 46800, "2027/02/19", true),
  p("3", "ワーク搬入ユニット", "KT-1103", "タイミングベルト", "TB-S8M-1200-25", "東和機工", 2, 6200, "2027/01/15", true),
  p("4", "ワーク搬入ユニット", "KT-1104", "ワーク有無検出用 光電センサ（反射形・耐油ケーブル5m付き）", "PEZ-R40-5M", "三葉制御", 4, 9800, "2027/01/15", true),
  p("5", "圧入ユニット", "KT-1201", "サーボプレス 20kN", "SPR-20K-150", "北斗電機", 1, 1280000, "2027/03/12", true),
  p("6", "圧入ユニット", "KT-1202", "ロードセル", "LCF-30K", "三葉制御", 1, 84000, "2027/01/29", true),
  p("7", "圧入ユニット", "KT-1203", "圧入治具 上型", "製作品", "", 1, 0, null, false),
  p("8", "圧入ユニット", "KT-1204", "圧入治具 下型（ワーク品番切り替え対応・位置決めピン2本付き）", "製作品", "", 1, 0, null, false),
  p("9", "安全・制御", "KT-1301", "安全ライトカーテン 検出高さ800mm", "SLC-800-14", "三葉制御", 2, 112000, "2027/02/05", true),
  p("10", "安全・制御", "KT-1302", "シーケンサ CPUユニット", "QX-CPU32", "北斗電機", 1, 158000, "2027/02/26", true),
  p("11", "安全・制御", "KT-1303", "操作盤筐体", "製作品", "", 1, 0, null, false),
]

export const units = ["ワーク搬入ユニット", "圧入ユニット", "安全・制御"]
export const suppliers = ["東和機工", "北斗電機", "三葉制御", "みなと精密工業株式会社 第二製造部"]

/** 組立開始に何日遅れるか */
export const lateDays = (p: Part, start: string) => (p.due ? Math.max(0, toDay(p.due) - toDay(start)) : 0)

export interface Cylinder { c: Conditions; /** 選んだ内径。null は条件に合う最小の内径 */ picked: number | null }
export const cylinderDefaults: Cylinder = { c: { mass: 45, stroke: 400, time: 1.2, pressure: 0.5, friction: 0.2, limit: 50, vertical: true }, picked: null }

type Page = "design-cylinder" | "design-parts"
/** 1つの設備の設計。どの画面で変えても履歴は1本で、行った順に戻る */
interface Design { cylinder: Cylinder; parts: Part[]; start: string; /** 最後に変えた画面 */ from: Page }
interface Store {
  history: ReturnType<typeof useHistory<Design>>
  cylinder: Cylinder; parts: Part[]; start: string
  setCylinder: (f: (v: Cylinder) => Cylinder, tag?: string) => void
  setStart: (v: string, tag?: string) => void
  update: (f: (l: Part[]) => Part[], tag?: string) => void
  /** シリンダ選定から、部品表へ追加する */
  add: (p: Omit<Part, "id" | "drawing">) => void
  /** 直前に追加した部品 */
  added: string | null; clearAdded: () => void
}
const Context = createContext<Store>(null!)
export const useDesign = () => useContext(Context)
/** 画面ごとに1回呼ぶ。設計の履歴に Ctrl+Z を割り当てる */
export function useDesignKeys() {
  const { undo, redo } = useDesign().history
  useShortcut("mod+z", undo)
  useShortcut("mod+shift+z", redo)
  useShortcut("mod+y", redo)
}

let serial = 0
/** ユニットの末尾に、続きの図番で追加する */
export function append(l: Part[], part: Omit<Part, "id" | "drawing">, id = `n${++serial}`) {
  const max = (list: Part[]) => Math.max(0, ...list.map((x) => Number(x.drawing.slice(3)) || 0))
  const mine = l.filter((x) => x.unit === part.unit)
  const next: Part = { ...part, id, drawing: `KT-${(mine.length ? max(mine) : 1100 + units.indexOf(part.unit) * 100) + 1}` }
  const at = l.findLastIndex((x) => x.unit === part.unit)
  return at < 0 ? [...l, next] : [...l.slice(0, at + 1), next, ...l.slice(at + 1)]
}

export function DesignProvider({ children }: { children: ReactNode }) {
  const h = useHistory<Design>({ cylinder: cylinderDefaults, parts, start: "2027/02/15", from: "design-parts" }, { shortcuts: false })
  const [added, setAdded] = useState<string | null>(null)
  const clearAdded = useCallback(() => setAdded(null), [])
  const now = h.value, before = useRef(now), moved = useRef<"undo" | "redo" | null>(null)
  // Excelのシートと同じで、ほかの画面で行った変更を戻したときは、変わった場所が見える画面へ移る
  useEffect(() => {
    const old = before.current, way = moved.current
    before.current = now; moved.current = null
    if (!way || old === now) return
    const page = location.hash.slice(1).split(".")[0], origin = (way === "undo" ? old : now).from
    if (page !== origin && !(page === "design-parts" && (old.parts !== now.parts || old.start !== now.start))) location.hash = origin
  }, [now])
  const undo = useCallback(() => { moved.current = "undo"; setAdded(null); h.undo() }, [h.undo])
  const redo = useCallback(() => { moved.current = "redo"; h.redo() }, [h.redo])
  const change = useCallback((from: Page, f: (d: Design) => Partial<Design>, tag?: string) => { moved.current = null; h.set((d) => ({ ...d, ...f(d), from }), tag) }, [h.set])
  const update = useCallback<Store["update"]>((f, tag) => change("design-parts", (d) => ({ parts: f(d.parts) }), tag), [change])
  const setStart = useCallback<Store["setStart"]>((start, tag) => change("design-parts", () => ({ start }), tag), [change])
  const setCylinder = useCallback<Store["setCylinder"]>((f, tag) => change("design-cylinder", (d) => ({ cylinder: f(d.cylinder) }), tag), [change])
  const add: Store["add"] = (part) => { const id = `n${++serial}`; change("design-cylinder", (d) => ({ parts: append(d.parts, part, id) })); setAdded(id) }
  return <Context.Provider value={{ history: { ...h, undo, redo }, cylinder: now.cylinder, parts: now.parts, start: now.start, setCylinder, setStart, update, add, added, clearAdded }}>{children}</Context.Provider>
}

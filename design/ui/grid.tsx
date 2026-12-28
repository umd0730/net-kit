import { ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, GripVertical, PanelRight, Plus } from "lucide-react"
import { Popover as P } from "radix-ui"
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react"
import { startDrag } from "@ui/lib/drag"
import { usePersistentState } from "@ui/lib/hooks"
import { fromTsv, isComposing, parseDate, parseNumber, toHalfWidth, toTsv } from "@ui/lib/input"
import { cn } from "@ui/lib/utils"
import { IconButton } from "./button"
import { Calendar } from "./calendar"
import { Checkbox } from "./checkbox"
import { ErrorMessage } from "./message"

export type Value = string | number | boolean | null
export interface Column<T> {
  key: string
  header: string
  /** 単位は見出しに書き、セルには繰り返さない */
  unit?: string
  width: number
  /** 行の名前になる列。1つの表に1つ。余りがあれば少し広がり、横に動かしても左に残る。名前と数値を離さないため、画面いっぱいには広げない */
  main?: boolean
  type?: "text" | "number" | "select" | "date" | "check"
  /** select の選択肢。空にしてよい列だけ "" を入れる */
  options?: string[]
  value: (r: T) => Value
  /** 表示とコピーに使う文字。省くと value から作る */
  text?: (r: T) => string
  render?: (r: T) => ReactNode
  /** 省くと読むだけの列 */
  editable?: boolean | ((r: T) => boolean)
  /** 入力を値に直す前の整形（型番を大文字にするなど） */
  clean?: (s: string) => string
  error?: (r: T) => string | undefined
  /** まだ保存していない値 */
  changed?: (r: T) => boolean
  /** グループの見出しと最下段に出す集計。値と同じ列に置く */
  total?: (rows: T[]) => ReactNode
  /** 日付を選ぶときに印を付ける日 */
  mark?: string | null
}
export interface Patch { row: string; key: string; value: Value }

interface Props<T> {
  /** 列幅と並び順を記憶するための名前 */
  id: string
  label: string
  columns: Column<T>[]
  rows: T[]
  rowKey: (r: T) => string
  rowName: (r: T) => string
  groupBy?: (r: T) => string
  /** 行がなくても表示するグループと、その順番 */
  groups?: string[]
  /** グループ名の右に添える情報 */
  groupInfo?: (rows: T[]) => ReactNode
  onPatch?: (patches: Patch[]) => void
  selected?: Set<string>
  onSelected?: (s: Set<string>) => void
  /** 詳細を開いている行。開いている間は、値を直しても並び順を変えない */
  openKey?: string | null
  onOpen?: (r: T) => void
  /** 見えている順の行。詳細の「次へ」「前へ」を、並べ替えた後の順で進めるために使う */
  onOrder?: (keys: string[]) => void
  onMove?: (keys: string[], group: string, before: string | null) => void
  onAdd?: (group: string) => void
  onRemove?: (keys: string[]) => void
  /** 画面側のボタンで足した行。渡すと、その行の名前をすぐ入力できるようにする */
  added?: string | null
  flash?: Set<string>
  footer?: ReactNode
  empty: ReactNode
  loading?: boolean
  error?: { message: string; onRetry: () => void }
}

interface Point { r: number; c: number }
type Sort = { key: string; desc: boolean } | null

const plain = (v: Value) => (v === null ? "" : typeof v === "boolean" ? (v ? "する" : "しない") : String(v))
const show = <T,>(c: Column<T>, r: T) => (c.text ? c.text(r) : c.type === "number" && typeof c.value(r) === "number" ? (c.value(r) as number).toLocaleString("ja-JP", { maximumFractionDigits: 6 }) : plain(c.value(r)))
const canEdit = <T,>(c: Column<T>, r: T) => (typeof c.editable === "function" ? c.editable(r) : !!c.editable)

/** 入力された文字を、列の種類に合う値へ直す。直せなければ undefined */
function parse<T>(c: Column<T>, s: string): Value | undefined {
  if (c.type === "number") return parseNumber(s)
  if (c.type === "date") return s.trim() === "" || s === "未定" ? null : parseDate(s)
  if (c.type === "check") return /^(?:する|true|1|○)$/i.test(s.trim()) ? true : /^(?:しない|false|0|)$/i.test(s.trim()) ? false : undefined
  const t = c.clean ? c.clean(s) : s.trim()
  if (c.type === "select") return c.options!.find((o) => o === t)
  return t
}
const complaint = { number: "数値で入力してください", date: "3/5 や 2027/03/05 の形で入力してください", select: "一覧にある値を選んでください", text: "", check: "" }

/**
 * 直接編集できる表。Excelと同じ操作で、範囲選択、入力、貼り付け、下方向へのコピーができる。
 * 見えないカーソル用の入力欄を1つだけ持ち、選択中のセルに重ねる。日本語入力の1文字目から正しく変換できる。
 */
export function Grid<T>(p: Props<T>) {
  const { columns, rowKey, selected, onSelected, onPatch } = p
  // 見るだけの一覧では、行のどこを押しても開く。編集できる表では、押したセルを選ぶ
  const wholeRow = !!p.onOpen && !columns.some((c) => c.editable)
  const [widths, setWidths] = usePersistentState<Record<string, number>>(`grid:${p.id}`, {})
  const [sort, setSort] = usePersistentState<Sort>(`gridsort:${p.id}`, null)
  const [closed, setClosed] = useState<Set<string>>(new Set())
  const [at, setAt] = useState<Point>({ r: 0, c: Math.max(0, columns.findIndex((c) => c.main)) })
  const [end, setEnd] = useState<Point>(at)
  const [focused, setFocused] = useState(false)
  const [draft, setDraft] = useState<string | null>(null)
  const [problem, setProblem] = useState("")
  const [moved, setMoved] = useState<number | null>(null)
  const [copied, setCopied] = useState<[Point, Point] | null>(null)
  const [fill, setFill] = useState<number | null>(null)
  const [drop, setDrop] = useState<{ group: string; before: string | null; top: number } | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const lastChecked = useRef<string | null>(null)
  const editing = draft !== null
  // 左端は、行の選択と移動に使う。どちらもない表では、余白だけにする
  const GUTTER = onSelected || p.onMove ? 48 : 16

  /* ---------- 並びとグループ ---------- */
  // 詳細を開いた時の並び。閉じるか、見出しを押し直すか、知らない行が増えるまで保つ
  const held = useRef<{ sort: Sort; order: Map<string, number> } | null>(null), opened = p.openKey != null
  const groups = useMemo(() => {
    const by = sort && columns.find((c) => c.key === sort.key), keep = opened && held.current?.sort === sort ? held.current.order : null
    const list = by && keep && p.rows.every((r) => keep.has(rowKey(r))) ? [...p.rows].sort((a, b) => keep.get(rowKey(a))! - keep.get(rowKey(b))!) : by ? [...p.rows].sort((a, b) => {
      const [x, y] = [by.value(a), by.value(b)]
      if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1 // 値がない行は常に最後
      const n = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "ja", { numeric: true })
      return sort!.desc ? -n : n
    }) : p.rows
    if (!p.groupBy) return [{ name: null as string | null, rows: list }]
    const names = p.groups ?? [...new Set(p.rows.map(p.groupBy))]
    return names.map((name) => ({ name: name as string | null, rows: list.filter((r) => p.groupBy!(r) === name) }))
  }, [p.rows, p.groupBy, p.groups, sort, columns, opened, rowKey])
  const flat = useMemo(() => groups.flatMap((g) => (g.name !== null && closed.has(g.name) ? [] : g.rows)), [groups, closed])
  const index = useMemo(() => new Map(flat.map((r, i) => [rowKey(r), i])), [flat, rowKey])
  useLayoutEffect(() => {
    const now = held.current, keys = groups.flatMap((g) => g.rows.map(rowKey))
    if (!opened) held.current = null
    else if (now?.sort !== sort || !keys.every((k) => now.order.has(k))) held.current = { sort, order: new Map(keys.map((k, i) => [k, i])) }
  }, [groups, opened, sort, rowKey])
  useEffect(() => p.onOrder?.(flat.map(rowKey)), [flat, rowKey, p.onOrder])

  const cursor = { r: Math.min(at.r, flat.length - 1), c: Math.min(at.c, columns.length - 1) }
  const tail = { r: Math.min(end.r, flat.length - 1), c: Math.min(end.c, columns.length - 1) }
  const top = Math.min(cursor.r, tail.r), bottom = Math.max(cursor.r, tail.r)
  const left = Math.min(cursor.c, tail.c), right = Math.max(cursor.c, tail.c)
  const many = top !== bottom || left !== right
  const row = flat[cursor.r] as T | undefined
  const col = columns[cursor.c]
  const template = `${GUTTER}px ${columns.map((c) => (c.main && !widths[c.key] ? `minmax(${c.width}px, ${Math.round(c.width * 1.4)}px)` : `${widths[c.key] ?? c.width}px`)).join(" ")} minmax(16px, 1fr)`

  // 集計のある最初の列より左は、グループ名や件数に使う
  const lead = columns.some((c) => c.total) ? columns.findIndex((c) => c.total) + 2 : columns.length + 3
  const totals = (rows: T[]) => columns.slice(columns.some((c) => c.total) ? lead - 2 : columns.length).map((c) => <span key={c.key} role="gridcell" className={cn("flex h-row items-center whitespace-nowrap px-2", c.type === "number" && "justify-end")}>{c.total?.(rows)}</span>)

  /* ---------- 選択範囲を実際のセルに重ねる ---------- */
  const cellOf = (r: number, c: number) => scroller.current?.querySelector<HTMLElement>(`[data-cell="${r}-${c}"]`)
  const rect = (a: Point, b: Point): CSSProperties | null => {
    const x = cellOf(Math.min(a.r, b.r), Math.min(a.c, b.c)), y = cellOf(Math.max(a.r, b.r), Math.max(a.c, b.c))
    if (!x || !y) return null
    const left = x.offsetLeft, top = x.offsetTop
    return { left, top, width: y.offsetLeft + y.offsetWidth - left, height: y.offsetTop + y.offsetHeight - top }
  }
  const [boxes, setBoxes] = useState<{ cursor: CSSProperties | null; range: CSSProperties | null; copied: CSSProperties | null; fill: CSSProperties | null }>({ cursor: null, range: null, copied: null, fill: null })
  const place = useCallback(() => {
    const next = {
      cursor: rect(cursor, cursor), range: many ? rect(cursor, tail) : null, copied: copied && rect(...copied),
      fill: fill !== null && fill > bottom ? rect({ r: bottom + 1, c: left }, { r: fill, c: right }) : null,
    }
    setBoxes((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next))
  }, [cursor.r, cursor.c, tail.r, tail.c, copied, fill, flat, template, columns])
  useLayoutEffect(place, [place])
  useEffect(() => {
    const o = new ResizeObserver(place)
    if (scroller.current) o.observe(scroller.current)
    return () => o.disconnect()
  }, [place])

  const reveal = (r: number, c: number) => requestAnimationFrame(() => {
    const cell = cellOf(r, c), box = scroller.current
    if (!cell || !box) return
    const head = 36, pinned = GUTTER
    if (cell.offsetTop - head < box.scrollTop) box.scrollTop = cell.offsetTop - head
    else if (cell.offsetTop + cell.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = cell.offsetTop + cell.offsetHeight - box.clientHeight
    if (columns[c].main) return
    if (cell.offsetLeft - pinned < box.scrollLeft) box.scrollLeft = cell.offsetLeft - pinned
    else if (cell.offsetLeft + cell.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollLeft = cell.offsetLeft + cell.offsetWidth - box.clientWidth
  })
  const go = (r: number, c: number, extend = false) => {
    const next = { r: Math.max(0, Math.min(flat.length - 1, r)), c: Math.max(0, Math.min(columns.length - 1, c)) }
    if (!extend) setAt(next)
    setEnd(next)
    reveal(next.r, next.c)
    if (!extend && p.openKey != null && p.onOpen && flat[next.r] && rowKey(flat[next.r]) !== p.openKey) p.onOpen(flat[next.r])
  }
  const focus = () => input.current?.focus({ preventScroll: true })
  // カーソルを、詳細で開いている行に合わせる。閉じて並べ直した後も、同じ行に置く
  const lastOpen = useRef<string | null>(null)
  const openAt = index.get(p.openKey ?? lastOpen.current ?? "")
  useLayoutEffect(() => {
    lastOpen.current = p.openKey ?? null
    if (openAt === undefined || openAt === at.r) return
    setAt((x) => ({ ...x, r: openAt })); setEnd({ c: at.c, r: openAt }); reveal(openAt, at.c)
  }, [p.openKey, openAt])

  /* ---------- 編集 ---------- */
  const options = useMemo(() => {
    if (!editing || col?.type !== "select") return []
    const q = toHalfWidth(draft).toLowerCase()
    const hit = col.options!.filter((o) => toHalfWidth(o).toLowerCase().includes(q))
    return row && draft === show(col, row) ? col.options! : hit
  }, [editing, draft, col, row])
  /** 印の付いた候補。↑↓ で動かすまでは、欄の文字と同じ候補。なければ先頭 */
  const option = moved ?? Math.max(0, options.indexOf(draft ?? ""))
  const write = (el: string) => { if (input.current) input.current.value = el }
  const begin = (text: string) => {
    if (!row || !canEdit(col, row) || col.type === "check") return
    write(text)
    setDraft(text)
    setProblem("")
    setMoved(null)
    focus()
    input.current?.select()
  }
  // 行を追加したら、その行の名前をすぐ入力できるようにする
  const known = useRef<Set<string> | null>(null)
  const greeted = useRef<string | null>(null)
  const add = (group: string) => { known.current = new Set(p.rows.map(rowKey)); p.onAdd!(group) }
  useEffect(() => {
    const fresh = p.added && p.added !== greeted.current ? index.get(p.added) : undefined
    const r = fresh ?? (known.current ? flat.findIndex((x) => !known.current!.has(rowKey(x))) : -1)
    if (r < 0) return
    known.current = null
    greeted.current = p.added ?? null
    go(r, Math.max(0, columns.findIndex((c) => c.main)))
    write("")
    setDraft("")
    focus()
  }, [flat, p.added])
  const finish = () => { write(""); setDraft(null); setProblem("") }
  /** 確定。範囲を選んで Ctrl+Enter を押すと、範囲のすべてに同じ値を入れる */
  const commit = (chosen?: string, all = false): boolean => {
    if (!row) return false
    // 選択肢の列では、印の付いた候補を採る。↑↓ で選んでも、欄の文字は変わらない
    const typed = input.current?.value ?? "", picked = chosen ?? (col.type === "select" ? options[option] ?? typed : typed)
    const value = parse(col, picked)
    if (value === undefined) { setProblem(complaint[col.type ?? "text"]); return false }
    const targets = all ? flat.slice(top, bottom + 1) : [row]
    const patches = targets.filter((r) => canEdit(col, r) && col.value(r) !== value).map((r) => ({ row: rowKey(r), key: col.key, value }))
    if (patches.length) onPatch?.(patches)
    finish()
    return true
  }
  const toggle = (rows: T[], c: Column<T>, value: boolean) => onPatch?.(rows.filter((r) => canEdit(c, r)).map((r) => ({ row: rowKey(r), key: c.key, value })))
  const block = (from: Point, to: Point) => flat.slice(Math.min(from.r, to.r), Math.max(from.r, to.r) + 1)

  const clear = () => {
    const patches: Patch[] = []
    for (const r of block(cursor, tail)) for (const c of columns.slice(left, right + 1)) if (canEdit(c, r) && c.type !== "check" && (c.type !== "select" || c.options!.includes(""))) patches.push({ row: rowKey(r), key: c.key, value: c.type === "number" || c.type === "date" ? null : "" })
    if (patches.length) onPatch?.(patches)
  }
  /** 選んだ範囲を下へ写す。D100 のように数字で終わる値は1行だけ選んだときに番号を進める */
  const fillDown = (from: number, to: number, count = bottom - top + 1) => {
    const patches: Patch[] = []
    for (let r = from; r <= to; r++) for (const c of columns.slice(left, right + 1)) {
      if (!canEdit(c, flat[r])) continue
      const source = flat[top + ((r - top) % count)], v = c.value(source)
      const serial = count === 1 && c.type !== "number" && typeof v === "string" && v.match(/^(.*?)(\d+)$/)
      patches.push({ row: rowKey(flat[r]), key: c.key, value: serial && c.type !== "date" && c.type !== "select" ? serial[1] + String(Number(serial[2]) + r - top).padStart(serial[2].length, "0") : v })
    }
    if (patches.length) onPatch?.(patches)
  }

  const paste = (text: string) => {
    const cells = fromTsv(text), patches: Patch[] = []
    // 1つの値を範囲に貼ると、範囲のすべてに入れる
    const single = cells.length === 1 && cells[0].length === 1
    const h = single ? bottom - top + 1 : cells.length, w = single ? right - left + 1 : cells[0].length
    for (let i = 0; i < h; i++) for (let j = 0; j < w; j++) {
      const r = flat[top + i], c = columns[left + j]
      if (!r || !c || !canEdit(c, r)) continue
      const value = parse(c, single ? cells[0][0] : cells[i][j] ?? "")
      if (value !== undefined) patches.push({ row: rowKey(r), key: c.key, value })
    }
    if (patches.length) onPatch?.(patches)
    setAt({ r: top, c: left })
    setEnd({ r: Math.min(flat.length - 1, top + h - 1), c: Math.min(columns.length - 1, left + w - 1) })
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isComposing(e)) return
    const mod = e.ctrlKey || e.metaKey
    const step = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key]
    const stop = () => { e.preventDefault(); e.stopPropagation() }
    if (editing) {
      if (e.key === "Escape") { stop(); finish() }
      else if (e.key === "Enter") { stop(); if (commit(undefined, mod) && !mod) go(cursor.r + (e.shiftKey ? -1 : 1), cursor.c) }
      else if (e.key === "Tab") { stop(); if (commit()) go(cursor.r, cursor.c + (e.shiftKey ? -1 : 1)) }
      else if (col.type === "select" && (e.key === "ArrowDown" || e.key === "ArrowUp") && options.length) { stop(); setMoved((option + step![0] + options.length) % options.length) }
      return
    }
    if (!row) return
    if (step && e.altKey) { stop(); if (step[0] && p.onMove && !sort) shift(step[0]); return }
    if (step) {
      stop()
      const from = e.shiftKey ? tail : cursor
      go(mod && step[0] ? (step[0] < 0 ? 0 : flat.length - 1) : from.r + step[0], mod && step[1] ? (step[1] < 0 ? 0 : columns.length - 1) : from.c + step[1], e.shiftKey)
    } else if (e.key === "Home" || e.key === "End") { stop(); go(mod ? (e.key === "Home" ? 0 : flat.length - 1) : cursor.r, e.key === "Home" ? 0 : columns.length - 1, e.shiftKey) }
    else if (e.key === "Enter" || e.key === "F2") {
      stop()
      if (col.type === "check" && canEdit(col, row)) toggle([row], col, !col.value(row))
      else if (canEdit(col, row)) begin(show(col, row))
      else p.onOpen?.(row)
    } else if (e.key === " ") {
      stop()
      if (e.shiftKey && onSelected) check(rowKey(row), false)
      else if (col.type === "check" && canEdit(col, row)) toggle(block(cursor, tail), col, !col.value(row))
      else p.onOpen?.(row)
    } else if (e.key === "Delete" || e.key === "Backspace") { stop(); if (selected?.size && p.onRemove) p.onRemove([...selected]); else clear() }
    else if (e.key === "Escape") {
      if (copied || many || selected?.size) { stop(); setCopied(null); setEnd(cursor); onSelected?.(new Set()) }
    } else if (mod && e.key === "a") { stop(); setAt({ r: 0, c: 0 }); setEnd({ r: flat.length - 1, c: columns.length - 1 }) }
    else if (mod && e.key === "d") { stop(); if (bottom > top) fillDown(top + 1, bottom, 1) }
  }

  /* ---------- 行の選択と移動 ---------- */
  const check = (key: string, range: boolean) => {
    if (!onSelected || !selected) return
    const next = new Set(selected), on = !selected.has(key)
    const a = lastChecked.current !== null ? index.get(lastChecked.current) : undefined, b = index.get(key)!
    const keys = range && a !== undefined ? flat.slice(Math.min(a, b), Math.max(a, b) + 1).map(rowKey) : [key]
    for (const k of keys) if (on) next.add(k); else next.delete(k)
    lastChecked.current = key
    onSelected(next)
  }
  /** Alt+↑↓。選んだ行を1つずつ動かす。端まで来たら、隣のグループへ移る */
  const carried = useRef<string | null>(null)
  const shift = (d: number) => {
    const here = rowKey(row!), keys = selected?.has(here) ? flat.map(rowKey).filter((k) => selected.has(k)) : [here]
    const edge = d < 0 ? keys[0] : keys.at(-1)!, g = groups.findIndex((x) => x.rows.some((r) => rowKey(r) === edge))
    const list = groups[g].rows.map(rowKey), i = list.indexOf(edge) + d
    const next = list[i] !== undefined ? g : g + d
    if (!groups[next]) return
    const rest = groups[next].rows.map(rowKey)
    const before = next !== g ? (d < 0 ? null : rest[0] ?? null) : d < 0 ? list[i] : list[i + 1] ?? null
    setClosed((s) => { const n = new Set(s); n.delete(groups[next].name ?? ""); return n })
    carried.current = here
    p.onMove!(keys, groups[next].name ?? "", before)
  }
  useEffect(() => {
    const r = carried.current !== null ? index.get(carried.current) : undefined
    if (r === undefined) return
    carried.current = null
    go(r, cursor.c)
  }, [index])
  const grab = (key: string) => (e: PointerEvent<HTMLElement>) => {
    e.stopPropagation()
    const keys = selected?.has(key) ? flat.map(rowKey).filter((k) => selected.has(k)) : [key]
    let target: typeof drop = null
    startDrag(e, {
      onMove: ({ y }) => {
        const box = scroller.current!, area = box.getBoundingClientRect()
        if (y > area.bottom - 32) box.scrollTop += 12
        else if (y < area.top + 64) box.scrollTop -= 12
        const lines = [...box.querySelectorAll<HTMLElement>("[data-line]")]
        const hit = lines.findLast((l) => l.getBoundingClientRect().top <= y) ?? lines[0]
        const group = hit.dataset.group!, b = hit.getBoundingClientRect(), k = hit.dataset.line!
        const lower = k === "" || y > b.top + b.height / 2
        const list = groups.find((g) => g.name === group)!.rows.map(rowKey)
        const before = k === "" ? list[0] ?? null : lower ? list[list.indexOf(k) + 1] ?? null : k
        target = { group, before, top: hit.offsetTop + (lower ? hit.offsetHeight : 0) }
        setDrop(target)
      },
      onEnd: (moved) => { setDrop(null); if (moved && target) p.onMove!(keys, target.group, target.before); focus() },
      onCancel: () => setDrop(null),
    })
  }
  const resize = (c: Column<T>) => (e: PointerEvent<HTMLElement>) => {
    e.stopPropagation()
    const from = cellHead(e.currentTarget).offsetWidth
    startDrag(e, { onMove: ({ dx }) => setWidths((w) => ({ ...w, [c.key]: Math.max(56, Math.round(from + dx)) })) })
  }
  const cellHead = (el: HTMLElement) => el.parentElement!

  const press = (r: number, c: number) => (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    if (editing && !commit()) return
    const again = !e.shiftKey && !many && focused && cursor.r === r && cursor.c === c
    go(r, c, e.shiftKey)
    focus()
    if (e.shiftKey) return
    startDrag(e, {
      onMove: ({ x, y }) => {
        const hit = document.elementsFromPoint(x, y).find((el) => (el as HTMLElement).dataset?.cell) as HTMLElement | undefined
        if (hit && scroller.current!.contains(hit)) { const [rr, cc] = hit.dataset.cell!.split("-").map(Number); setEnd({ r: rr, c: cc }) }
      },
      onEnd: (moved) => {
        const column = columns[c], item = flat[r]
        if (moved || !item) return
        if (column.type === "check" && canEdit(column, item)) toggle([item], column, !column.value(item))
        else if (again && canEdit(column, item)) begin(show(column, item))
      },
    })
  }
  const pullFill = (e: PointerEvent<HTMLElement>) => {
    e.preventDefault()
    e.stopPropagation()
    let to = bottom
    startDrag(e, {
      onMove: ({ y }) => {
        const cells = flat.map((_, r) => cellOf(r, left)!)
        to = Math.max(bottom, cells.findLastIndex((el) => el.getBoundingClientRect().top <= y))
        setFill(to)
      },
      onEnd: () => { setFill(null); if (to > bottom) { fillDown(bottom + 1, to); setEnd({ r: to, c: right }) } focus() },
      onCancel: () => setFill(null),
    })
  }

  const inRange = (r: number, c: number) => many && r >= top && r <= bottom && c >= left && c <= right
  const error = row && col?.error?.(row)
  const all = selected && flat.length > 0 && flat.every((r) => selected.has(rowKey(r)))
  const picker = editing && (col.type === "select" || col.type === "date")
  const pinned = !!col?.main
  // 範囲が固定列を含むときは、枠を固定列の上に描く。下に描くと左と下の線が隠れる
  const frame = columns.slice(left, right + 1).some((c) => c.main) ? "z-cursor" : "z-cell"

  return (
    <div ref={scroller} onScroll={place} className="relative min-h-0 min-w-0 flex-1 overflow-auto" style={{ "--cols": template } as CSSProperties}>
      <div role="grid" aria-label={p.label} aria-rowcount={flat.length} aria-multiselectable className="min-w-fit">
        <div role="row" className="sticky top-0 z-sticky grid grid-cols-(--cols) border-b border-border-strong bg-surface text-text-muted">
          <div role="columnheader" className="group/head sticky left-0 flex h-row items-center justify-end bg-surface pr-2">
            {onSelected && <Checkbox aria-label="すべての行を選択" checked={all ? true : selected!.size ? "indeterminate" : false} onCheckedChange={() => onSelected(all ? new Set() : new Set(flat.map(rowKey)))} />}
          </div>
          {columns.map((c) => {
            const active = sort?.key === c.key
            return (
              <div key={c.key} role="columnheader" aria-sort={active ? (sort.desc ? "descending" : "ascending") : undefined} style={c.main ? { left: GUTTER } : undefined} className={cn("group/col relative flex h-row items-center", c.main && "sticky z-pin bg-surface")}>
                <button type="button" onClick={() => setSort(!active ? { key: c.key, desc: false } : sort.desc ? null : { key: c.key, desc: true })} className={cn("focus-inset flex h-row min-w-0 flex-1 items-center gap-1 whitespace-nowrap px-2 transition-colors hover:text-text", c.type === "number" && "flex-row-reverse", active && "font-bold text-text")}>
                  <span>{c.header}{c.unit && ` ${c.unit}`}</span>
                  {active && (sort.desc ? <ArrowDown className="size-3 shrink-0" aria-hidden /> : <ArrowUp className="size-3 shrink-0" aria-hidden />)}
                </button>
                <span aria-hidden onPointerDown={resize(c)} onDoubleClick={() => setWidths((w) => { const { [c.key]: _, ...rest } = w; return rest })} className="absolute inset-y-2 right-0 w-2 cursor-col-resize touch-none border-r border-transparent transition-colors hover:border-brand group-hover/head:border-border-strong group-hover/col:border-border-strong" />
              </div>
            )
          })}
        </div>
        {groups.map((g) => (
          <Fragment key={g.name ?? "all"}>
            {g.name !== null && (
              <div role="row" data-line="" data-group={g.name} className="grid grid-cols-(--cols) border-b border-border bg-bg font-bold">
                <span role="gridcell" style={{ gridColumn: `1 / ${lead}` }} className="flex items-center gap-2">
                  <button type="button" aria-expanded={!closed.has(g.name)} onClick={() => setClosed((s) => { const n = new Set(s); if (!n.delete(g.name!)) n.add(g.name!); return n })} className="focus-inset flex h-row items-center gap-2 whitespace-nowrap pl-6 pr-2 hover:text-text">
                    {closed.has(g.name) ? <ChevronRight className="size-4 text-text-muted" aria-hidden /> : <ChevronDown className="size-4 text-text-muted" aria-hidden />}
                    {g.name}<span className="font-normal text-text-muted">{g.rows.length}</span>
                  </button>
                  {p.onAdd && <IconButton label={`${g.name}に行を追加`} onClick={() => { setClosed((s) => { const n = new Set(s); n.delete(g.name!); return n }); add(g.name!) }}><Plus aria-hidden /></IconButton>}
                  {p.groupInfo && <span className="whitespace-nowrap pl-2 font-normal text-text-muted">{p.groupInfo(g.rows)}</span>}
                </span>
                {totals(g.rows)}
              </div>
            )}
            {!(g.name !== null && closed.has(g.name)) && g.rows.map((r) => {
              const key = rowKey(r), i = index.get(key)!, on = !!selected?.has(key), open = p.openKey === key
              // 範囲を選んでいる間は、行のホバーを止める。範囲の青と行の灰色が重なると、どこまで選んだか読めなくなる
              const tone = on || open ? "bg-selected" : many ? "bg-surface" : "bg-surface transition-colors group-hover/row:bg-hover"
              return (
                <div key={key} role="row" data-line={key} data-group={g.name ?? ""} data-row={key} aria-selected={on || open} className={cn("grid grid-cols-(--cols) border-b border-border", !many && "group/row", tone, !(on || open || many) && "hover:bg-hover", p.flash?.has(key) && "animate-flash")}>
                  <div role="gridcell" className={cn("group/gutter sticky left-0 z-pin flex h-row items-center justify-end gap-1 pr-2", tone, p.flash?.has(key) && "animate-flash")}>
                    {p.onMove && !sort && <span aria-hidden title="引いて移動。キーボードでは Alt+↑↓" onPointerDown={grab(key)} className="flex h-row cursor-grab touch-none items-center text-text-muted opacity-0 transition-opacity group-hover/gutter:opacity-100 group-hover/row:opacity-100"><GripVertical className="size-4" /></span>}
                    {/* Tab は行の数だけ止めず、すぐ表のカーソルへ進む。キーボードでは Shift+Space で選ぶ */}
                    {onSelected && <Checkbox tabIndex={-1} aria-label={`${p.rowName(r)}を選択`} checked={on} onClick={(e) => check(key, e.shiftKey)} className={cn("transition-opacity", !on && !selected!.size && "opacity-0 focus-visible:opacity-100 group-hover/gutter:opacity-100 group-hover/row:opacity-100")} />}
                  </div>
                  {columns.map((c, j) => {
                    const bad = c.error?.(r), edit = canEdit(c, r)
                    return (
                      <div
                        key={c.key} role="gridcell" data-cell={`${i}-${j}`} aria-invalid={bad ? true : undefined}
                        onPointerDown={press(i, j)} onDoubleClick={() => (edit ? begin(show(c, r)) : p.onOpen?.(r))} onClick={(e) => { if (wholeRow && !e.shiftKey && !many) p.onOpen!(r) }}
                        style={c.main ? { left: GUTTER } : undefined}
                        className={cn("relative flex h-row min-w-0 select-none items-center gap-2 whitespace-nowrap px-2", wholeRow ? "cursor-pointer" : "cursor-default", c.type === "number" && "justify-end", c.main && cn("sticky z-pin", inRange(i, j) ? "bg-selected" : tone, p.flash?.has(key) && "animate-flash"), inRange(i, j) && "bg-selected", bad && "bg-danger-subtle text-danger", !edit && c.editable && "text-text-disabled")}
                      >
                        {c.type === "check" ? (c.value(r) ? <Check className="size-4 text-text-muted" aria-label="する" /> : <span>しない</span>)
                          : c.render ? c.render(r) : <span className="truncate" title={show(c, r)}>{show(c, r)}</span>}
                        {c.changed?.(r) && <span aria-label="未保存" className={cn("absolute top-0 size-2 bg-warning", c.type === "number" ? "right-0 rounded-bl-mark" : "left-0 rounded-br-mark")} />}
                        {c.main && p.onOpen && !wholeRow && (
                          <button type="button" tabIndex={-1} aria-label={`${p.rowName(r)}の詳細`} onPointerDown={(e) => e.stopPropagation()} onClick={() => { setAt({ r: i, c: j }); setEnd({ r: i, c: j }); p.onOpen!(r); focus() }} className="press ml-auto flex h-6 shrink-0 items-center gap-1 rounded-control border border-border-strong bg-surface px-2 text-text-muted opacity-0 shadow-control hover:text-text group-hover/row:opacity-100"><PanelRight className="size-3" aria-hidden />開く</button>
                        )}
                      </div>
                    )
                  })}
                </div>
              )
            })}
            {p.onAdd && g.name === null && (
              <div role="row"><div role="gridcell"><button type="button" onClick={() => add("")} className="focus-inset flex h-row w-full items-center gap-2 border-b border-border pl-6 text-text-muted transition-colors hover:bg-hover hover:text-text"><Plus className="size-4" aria-hidden />行を追加</button></div></div>
            )}
          </Fragment>
        ))}
        {/* 読み込み中も行の高さを保ち、終わったときに位置がずれないようにする */}
        {p.loading && Array.from({ length: 8 }, (_, i) => (
          <div key={i} aria-hidden className="grid h-row grid-cols-(--cols) items-center border-b border-border"><span />{columns.map((c, j) => <span key={c.key} className="px-2"><span className={cn("block h-2 rounded-mark bg-hover", (i + j) % 3 ? "w-1/2" : "w-3/4", c.type === "number" && "ml-auto")} /></span>)}</div>
        ))}
        {(p.footer || columns.some((c) => c.total)) && flat.length > 0 && (
          <div role="row" className="sticky bottom-0 z-sticky grid grid-cols-(--cols) items-center border-b border-t border-b-border border-t-border-strong bg-surface font-bold">
            <span role="gridcell" style={{ gridColumn: `1 / ${lead}` }} className="flex h-row items-center gap-6 whitespace-nowrap pl-6 font-normal">{p.footer}</span>
            {totals(flat)}
          </div>
        )}
      </div>
      {p.loading && <span role="status" className="sr-only">読み込み中</span>}
      {p.error && !p.loading && <ErrorMessage onRetry={p.error.onRetry}>{p.error.message}</ErrorMessage>}
      {flat.length === 0 && !p.loading && !p.error && !p.onAdd && p.empty}

      {boxes.range && <span aria-hidden style={boxes.range} className={cn("pointer-events-none absolute border border-brand", frame)} />}
      {boxes.copied && <span aria-hidden style={boxes.copied} className="pointer-events-none absolute z-cursor border-2 border-dashed border-brand" />}
      {boxes.fill && <span aria-hidden style={boxes.fill} className={cn("pointer-events-none absolute border border-dashed border-brand", frame)} />}
      {drop && <span aria-hidden style={{ top: drop.top - 1 }} className="pointer-events-none absolute inset-x-0 z-cursor h-1 bg-brand" />}
      {row && (
        <P.Root open={picker || !!problem || (focused && !editing && !!error)}>
          <P.Anchor asChild>
            <div style={boxes.cursor ?? { visibility: "hidden" }} className={cn("absolute", pinned ? "z-cursor" : "z-cell", !editing && "pointer-events-none")}>
              <input
                ref={input}
                data-cursor data-idle={editing ? undefined : ""} data-opened={p.openKey != null && rowKey(row) === p.openKey ? "" : undefined}
                aria-label={`${p.rowName(row)} ${col.header} ${show(col, row)}`}
                aria-invalid={problem || error ? true : undefined}
                autoComplete="off" spellCheck={false} inputMode={col.type === "number" ? "decimal" : undefined}
                readOnly={!canEdit(col, row) || col.type === "check"}
                onKeyDown={onKeyDown}
                onInput={(e) => { setDraft(e.currentTarget.value); setMoved(null); setProblem("") }}
                onFocus={() => setFocused(true)}
                onBlur={() => { if (editing && !commit()) finish(); setFocused(false) }}
                onCopy={(e) => { if (editing) return; e.preventDefault(); e.clipboardData.setData("text/plain", toTsv(block(cursor, tail).map((r) => columns.slice(left, right + 1).map((c) => (c.type === "number" ? plain(c.value(r)) : show(c, r)))))); setCopied([{ r: top, c: left }, { r: bottom, c: right }]) }}
                onCut={(e) => { if (editing) return; e.preventDefault(); e.clipboardData.setData("text/plain", toTsv(block(cursor, tail).map((r) => columns.slice(left, right + 1).map((c) => show(c, r))))); clear() }}
                onPaste={(e) => { if (editing) return; e.preventDefault(); paste(e.clipboardData.getData("text")); setCopied(null) }}
                className={cn("size-full px-2 outline-none", col.type === "number" && "text-right", editing ? "border-2 border-brand bg-raised text-text shadow-overlay" : cn("cursor-default bg-transparent text-transparent caret-transparent", focused ? "border-2 border-brand" : "border border-transparent"), problem && "border-danger")}
              />
              {focused && !editing && canEdit(columns[right], flat[bottom]) && !many && onPatch && col.type !== "check" && (
                <span aria-hidden onPointerDown={pullFill} className="pointer-events-auto absolute -bottom-1 -right-1 size-2 cursor-crosshair touch-none border border-surface bg-brand" />
              )}
            </div>
          </P.Anchor>
          <P.Portal>
            <P.Content align="start" sideOffset={4} collisionPadding={8} onOpenAutoFocus={(e) => e.preventDefault()} onCloseAutoFocus={(e) => e.preventDefault()} className="z-menu min-w-menu animate-open overflow-hidden rounded-overlay border border-border-strong bg-raised shadow-overlay">
              {(problem || (error && !editing)) && <p role="alert" className="px-3 py-2 text-danger">{problem || error}</p>}
              {picker && col.type === "date" && <Calendar value={parseDate(draft ?? "") ?? (col.value(row) as string | null)} mark={col.mark} onPick={(v) => { if (commit(v)) focus() }} />}
              {picker && col.type === "select" && (
                <ul role="listbox" aria-label={col.header} className="max-h-palette overflow-y-auto p-1">
                  {options.map((o, i) => (
                    <li key={o} role="option" aria-selected={i === option} onPointerDown={(e) => { e.preventDefault(); commit(o); focus() }} className={cn("flex h-control items-center gap-2 whitespace-nowrap rounded-control px-2", i === option ? "bg-selected" : "hover:bg-hover")}>
                      <span className="w-4 shrink-0">{o === col.value(row) && <Check className="size-4" aria-hidden />}</span>{o}
                    </li>
                  ))}
                  {options.length === 0 && <li className="px-2 py-1 text-text-muted">一致する値がありません</li>}
                </ul>
              )}
            </P.Content>
          </P.Portal>
        </P.Root>
      )}
      {boxes.range && focused && !editing && onPatch && columns.slice(left, right + 1).some((c) => c.editable) && (
        <span aria-hidden onPointerDown={pullFill} style={{ left: Number(boxes.range.left) + Number(boxes.range.width) - 5, top: Number(boxes.range.top) + Number(boxes.range.height) - 5 }} className="absolute z-cursor size-2 cursor-crosshair touch-none border border-surface bg-brand" />
      )}
    </div>
  )
}

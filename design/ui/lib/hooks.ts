import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react"
import { isComposing } from "./input"

/** 表示設定（絞り込み、並び順、列幅、配色）を端末に記憶する。業務データの保存には使わない */
export function usePersistentState<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = localStorage.getItem(`ui:${key}`)
      return saved === null ? initial : (JSON.parse(saved) as T)
    } catch {
      return initial
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem(`ui:${key}`, JSON.stringify(value))
    } catch {
      // 保存できない環境では記憶しないだけで、操作は続けられる
    }
  }, [key, value])
  return [value, setValue] as const
}

export function useMediaQuery(query: string) {
  return useSyncExternalStore(
    useCallback((notify) => {
      const m = matchMedia(query)
      m.addEventListener("change", notify)
      return () => m.removeEventListener("change", notify)
    }, [query]),
    () => matchMedia(query).matches,
  )
}
/** tokens.css の --breakpoint-md と同じ値 */
export const useIsWide = () => useMediaQuery("(min-width: 75rem)")

/** 内側の余白を除いた寸法。ResizeObserver の contentRect と同じ範囲 */
const inner = (e: HTMLElement) => {
  const s = getComputedStyle(e), n = parseFloat
  return { width: Math.floor(e.clientWidth - n(s.paddingLeft) - n(s.paddingRight)), height: Math.floor(e.clientHeight - n(s.paddingTop) - n(s.paddingBottom)) }
}

/** 要素の幅。グラフを描画領域に合わせるために使う */
export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(0)
  // 最初の描画より前に測る。後から測ると、出た直後に図が動く
  useLayoutEffect(() => {
    if (!ref.current) return
    setWidth(inner(ref.current).width)
    const o = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)))
    o.observe(ref.current)
    return () => o.disconnect()
  }, [])
  return [ref, width] as const
}

/** 要素の幅と高さ */
export function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    if (!ref.current) return
    setSize(inner(ref.current))
    const o = new ResizeObserver(([e]) => setSize({ width: Math.floor(e.contentRect.width), height: Math.floor(e.contentRect.height) }))
    o.observe(ref.current)
    return () => o.disconnect()
  }, [])
  return [ref, size] as const
}

export function useHash() {
  return useSyncExternalStore(
    (notify) => {
      addEventListener("hashchange", notify)
      return () => removeEventListener("hashchange", notify)
    },
    () => location.hash.slice(1),
  )
}

/** 画面名と、続けて指定された対象。#plc-status.p2 なら ["plc-status", "p2"] */
export function useRoute() {
  const [page, target = null] = useHash().split(".")
  return [page, target] as const
}

/**
 * 選択中の要素の位置と大きさ。選択の背景を1つだけ置き、選び直したときに滑らせるために使う。
 * 最初の表示では動かさない。
 */
export function useThumb<T extends HTMLElement>(selected: string) {
  const root = useRef<T>(null)
  const [box, setBox] = useState<CSSProperties | null>(null)
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const place = () => {
      const on = el.querySelector<HTMLElement>(`[data-thumb="${selected}"]`)
      setBox(on ? { width: on.offsetWidth, height: on.offsetHeight, translate: `${on.offsetLeft}px ${on.offsetTop}px` } : null)
    }
    place()
    const o = new ResizeObserver(place)
    o.observe(el)
    return () => o.disconnect()
  }, [selected])
  return [root, box] as const
}

/**
 * 処理中の表示。150ms以内に終われば出さず、出したら300msは残す。
 * 一瞬だけ回転の印が出て、画面がちらつくのを防ぐ。
 */
export function useBusy(active: boolean) {
  const [shown, setShown] = useState(false)
  const since = useRef(0)
  useEffect(() => {
    if (active === shown) return
    const wait = active ? 150 : Math.max(0, 300 - (Date.now() - since.current))
    const id = setTimeout(() => { if (active) since.current = Date.now(); setShown(active) }, wait)
    return () => clearTimeout(id)
  }, [active, shown])
  return shown
}

/** 文字を入力中か。1文字のショートカットを使う前に確認する */
export const isEditing = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(?:INPUT|TEXTAREA|SELECT)$/.test(target.tagName))

/** 送信時に、最初のエラーへ移動する。描画の後に呼ぶ */
export const focusFirstError = (root: HTMLElement | null) =>
  requestAnimationFrame(() => root?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus({ focusVisible: true } as FocusOptions))

/** フォーカスを to に戻す。もう画面になければ、開いている対象、表のカーソル、図の最初の点、画面の先頭の順に移す */
export function restoreFocus(to?: Element | null) {
  const next = to?.isConnected && to !== document.body ? to : ["[data-opened]", "main [data-cursor]", "main svg [tabindex='0']"].reduce<Element | null>((e, q) => e ?? document.querySelector(q), null)
  if (next) return (next as HTMLElement | SVGElement).focus({ preventScroll: true })
  // 画面の先頭。次の Tab が、ナビからではなく画面の中の最初の操作へ進む
  const main = document.querySelector("main")
  if (main) { main.tabIndex = -1; main.style.outline = "none"; main.focus({ preventScroll: true }) }
}

/** 開くボタンを持たないダイアログで使う。閉じたとき、開く直前にいた場所へフォーカスを戻す。戻り値を onCloseAutoFocus に渡す */
export function useReturnFocus(open: boolean) {
  const from = useRef<Element | null>(null), was = useRef(false)
  if (open && !was.current) from.current = document.activeElement
  was.current = open
  return (e: Event) => {
    e.preventDefault()
    const now = document.activeElement
    if (!now || now === document.body || (e.currentTarget as Element | null)?.contains(now)) restoreFocus(from.current)
  }
}

/** フォーカスのある要素が画面から消えたとき、行き先を失わないようにする。同じ役割と名前の要素（描き直したタブなど）があればそこへ、なければ restoreFocus の順に移す。Root が使う */
export function useKeepFocus() {
  useEffect(() => {
    let last: Element | null = null, sign = ""
    const signOf = (e: Element) => `${e.tagName} ${e.getAttribute("role") ?? ""} ${e.getAttribute("aria-label") ?? e.textContent?.trim()}`
    const onFocus = (e: FocusEvent) => { if (!(e.target instanceof Element)) return; last = e.target; sign = signOf(last) }
    const lost = () => !!last && !last.isConnected && (!document.activeElement || document.activeElement === document.body)
    const o = new MutationObserver(() => { if (lost()) requestAnimationFrame(() => { if (!lost()) return; const tag = last!.tagName; last = null; restoreFocus([...document.querySelectorAll(tag)].find((e) => signOf(e) === sign)) }) })
    addEventListener("focusin", onFocus)
    o.observe(document.body, { childList: true, subtree: true })
    return () => { removeEventListener("focusin", onFocus); o.disconnect() }
  }, [])
}

/** 画面全体のショートカット。入力中とダイアログの表示中は動かさない。combo は "f"、"mod+s"、"mod+shift+z" の形 */
export function useShortcut(combo: string, run: () => void, { whileEditing = false, enabled = true } = {}) {
  const latest = useRef(run)
  latest.current = run
  useEffect(() => {
    if (!enabled) return
    const parts = combo === "+" ? ["+"] : combo.split("+"), key = parts.at(-1)!
    const mod = parts.includes("mod"), shift = parts.includes("shift")
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.key.toLowerCase() !== key || (e.ctrlKey || e.metaKey) !== mod || e.altKey) return
      if ((mod || /[a-z]/.test(key)) && e.shiftKey !== shift) return
      // 表のカーソルと、まだ何も打っていない入力欄（data-idle）は、文字を打つと編集が始まるので1文字のショートカットは使わず、Ctrlとの組み合わせだけ受け付ける
      const idle = mod && e.target instanceof HTMLElement && e.target.dataset.idle !== undefined
      if (!whileEditing && !idle && isEditing(e.target)) return
      if (document.querySelector('[role="dialog"][data-modal]')) return
      e.preventDefault()
      latest.current()
    }
    addEventListener("keydown", onKey)
    return () => removeEventListener("keydown", onKey)
  }, [combo, whileEditing, enabled])
}

/** 中身が同じか。素のオブジェクトと配列だけをたどる */
const same = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false
  const kind = Object.getPrototypeOf(a)
  if (kind !== Object.getPrototypeOf(b) || (kind !== Object.prototype && kind !== Array.prototype)) return false
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>, keys = Object.keys(x)
  return keys.length === Object.keys(y).length && keys.every((k) => same(x[k], y[k]))
}

interface History<T> { past: T[]; now: T; future: T[]; tag: string | null }
const DEPTH = 100
/** 画面を離れても残す履歴 */
const keptHistory = new Map<string, unknown>()
const watchers = new Set<() => void>()
const changed = () => watchers.forEach((w) => w())
/** どれかの履歴が変わったとき。通知の「元に戻す」が、後から行った別の操作を戻さないようにするために使う */
export const onHistoryChange = (w: () => void) => { watchers.add(w); return () => { watchers.delete(w) } }
/**
 * 取り消しとやり直しができる状態。Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y。
 * tag が同じ連続した変更（ドラッグ中の値など）は1回分にまとめる。操作の終わりに seal を呼ぶ。
 * 社外へ送った記録のように、取り消しても事実が変わらないものは rewrite で書く。Ctrl+Z の後も残る。
 * keep に名前を渡すと、ほかの画面へ移って戻っても、入力と取り消しの順番が残る。
 */
export function useHistory<T>(initial: T | (() => T), { shortcuts = true, keep }: { shortcuts?: boolean; keep?: string } = {}) {
  const [h, setH] = useState<History<T>>(() => (keep && (keptHistory.get(keep) as History<T> | undefined)) || ({ past: [], now: typeof initial === "function" ? (initial as () => T)() : initial, future: [], tag: null }))
  useEffect(() => { if (keep) keptHistory.set(keep, h) }, [keep, h])
  const set = useCallback((next: T | ((v: T) => T), tag: string | null = null) => { changed(); setH((x) => {
    const now = typeof next === "function" ? (next as (v: T) => T)(x.now) : next
    // 何も変わらない変更は積まない。続けた変更が始まる前の値に戻ったときは、その1回分をなくす
    if (same(now, x.now)) return x
    if (tag !== null && tag === x.tag && x.past.length && same(now, x.past.at(-1))) return { past: x.past.slice(0, -1), now: x.past.at(-1)!, future: [], tag: null }
    return { past: tag !== null && tag === x.tag ? x.past : [...x.past.slice(-DEPTH), x.now], now, future: [], tag }
  }) }, [])
  const seal = useCallback(() => setH((x) => ({ ...x, tag: null })), [])
  const rewrite = useCallback((f: (v: T) => T) => setH((x) => ({ ...x, past: x.past.map(f), now: f(x.now), future: x.future.map(f) })), [])
  const undo = useCallback(() => { changed(); setH((x) => (x.past.length ? { past: x.past.slice(0, -1), now: x.past.at(-1)!, future: [x.now, ...x.future], tag: null } : x)) }, [])
  const redo = useCallback(() => { changed(); setH((x) => (x.future.length ? { past: [...x.past, x.now], now: x.future[0], future: x.future.slice(1), tag: null } : x)) }, [])
  // Enter は確定なので、その後の変更は別の1回分にする
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Enter" && !isComposing(e)) seal() }
    addEventListener("keydown", onKey)
    return () => removeEventListener("keydown", onKey)
  }, [seal])
  useShortcut("mod+z", undo, { enabled: shortcuts })
  useShortcut("mod+shift+z", redo, { enabled: shortcuts })
  useShortcut("mod+y", redo, { enabled: shortcuts })
  return { value: h.now, set, rewrite, seal, undo, redo, canUndo: h.past.length > 0, canRedo: h.future.length > 0 }
}

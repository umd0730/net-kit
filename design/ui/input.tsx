import { Minus, Plus, Search, X } from "lucide-react"
import { useEffect, useRef, useState, type ChangeEvent, type ComponentProps, type CompositionEvent, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from "react"
import { startDrag } from "@ui/lib/drag"
import { isEditing } from "@ui/lib/hooks"
import { isComposing, parseDate, parseNumber, parseTime } from "@ui/lib/input"
import { cn } from "@ui/lib/utils"

const box =
  "h-control w-full min-w-0 rounded-control border border-border-control bg-surface px-2 text-text transition-colors hover:border-text-muted " +
  "aria-invalid:border-danger aria-invalid:bg-danger-subtle disabled:cursor-not-allowed disabled:border-border disabled:bg-bg disabled:text-text-disabled " +
  "enabled:read-only:border-transparent enabled:read-only:bg-transparent enabled:read-only:px-0"
type InputProps = ComponentProps<"input">

export function Input({ className, ...props }: InputProps) {
  return <input autoComplete="off" spellCheck={false} {...props} className={cn(box, className)} />
}

type CommitProps<T> = Omit<InputProps, "value" | "onChange"> & { value: T; onChange: (v: T) => void }

/** 入力途中の文字列を保持し、確定時に整形する。変換中は値を親へ渡さない。Enter で確定し、Esc で最後に確定した値に戻す */
function useDraft<T>(value: T, format: (v: T) => string, parse: (s: string) => T | undefined, onChange: (v: T) => void, own: Pick<InputProps, "onFocus" | "onBlur" | "onKeyDown">, invalid: (s: string) => boolean = () => false) {
  const [draft, setDraft] = useState<string | null>(null)
  const composing = useRef(false)
  // 確定していない変更が始まる前の値。なければ null
  const before = useRef<{ value: T } | null>(null)
  const begin = () => { before.current ??= { value } }
  const push = (s: string) => {
    const v = parse(s)
    if (v !== undefined && v !== value) onChange(v)
  }
  const wrong = draft !== null && !composing.current && invalid(draft)
  return {
    wrong,
    value: draft ?? format(value),
    onChange: (e: ChangeEvent<HTMLInputElement>) => {
      begin(); setDraft(e.target.value)
      if (!composing.current) push(e.target.value)
    },
    onCompositionStart: () => { composing.current = true },
    onCompositionEnd: (e: CompositionEvent<HTMLInputElement>) => {
      composing.current = false
      push(e.currentTarget.value)
    },
    onFocus: (e: FocusEvent<HTMLInputElement>) => { before.current = null; own.onFocus?.(e) },
    onBlur: (e: FocusEvent<HTMLInputElement>) => { if (wrong && before.current && before.current.value !== value) onChange(before.current.value); setDraft(null); before.current = null; own.onBlur?.(e) },
    onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => {
      // 何も変えていないときの Esc は、詳細やダイアログを閉じる操作としてそのまま渡す
      if (e.key === "Escape" && !isComposing(e) && before.current) {
        e.preventDefault(); e.stopPropagation()
        setDraft(null)
        if (before.current.value !== value) onChange(before.current.value)
        before.current = null
        return
      }
      if (e.key === "Enter" && !isComposing(e)) {
        if (wrong) { e.preventDefault(); return }
        setDraft(null); before.current = null
      }
      if (draft === null && (e.ctrlKey || e.metaKey) && /^[zy]$/i.test(e.key)) before.current = null
      own.onKeyDown?.(e)
    },
    // 打っている途中でなければ、Ctrl+Z を画面の「元に戻す」として受け付ける（useShortcut）
    "data-idle": draft === null ? "" : undefined,
    begin,
    reset: () => setDraft(null),
  }
}

export interface Step { step: number; min: number; max: number }
/** 刻みに合わせて増減する。小数の誤差を残さない */
export const stepBy = (value: number | null, count: number, { step, min, max }: Step) =>
  Number(Math.min(max, Math.max(min, Math.round((value ?? min) / step + count) * step)).toFixed(6))

/**
 * 項目名を左右にドラッグして値を変える。Esc で始める前の値に戻す。キーボードでは欄の中の ↑↓ が同じ操作になる。
 * Field の labelProps に渡す。履歴をまとめているときは、onEnd で seal を呼ぶ。
 */
export function scrub<T extends number | null>(value: T, onChange: (v: T | number) => void, limits: Step, onEnd?: () => void): ComponentProps<"label"> {
  return {
    className: "cursor-ew-resize touch-none select-none",
    onPointerDown: (e: PointerEvent<HTMLLabelElement>) => {
      let last = 0
      startDrag(e, {
        onMove: ({ dx }) => {
          const count = Math.trunc(dx / 6)
          if (count === last) return
          last = count
          onChange(stepBy(value, count, limits))
        },
        onEnd,
        onCancel: () => { onChange(value); onEnd?.() },
      })
    },
  }
}

/** 単位の幅。全角は1文字分、半角はその6割強とみなす */
const unitWidth = (unit: string) => [...unit].reduce((w, c) => w + (c.charCodeAt(0) < 256 ? 0.65 : 1), 0)

/**
 * 数値。全角で入力しても半角にする。単位は欄の中に置く。limits を渡すと ↑↓ で増減し、Shift を押すと10倍で動く。
 * 項目名の下にエラー文を出す場所がない欄では strict を付ける。空欄と範囲外の値を渡さず、欄のそばに入れるべき値を出し、離れると元の値に戻す。
 */
export function NumberInput({ value, onChange, unit, digits, limits, strict, className, style, onFocus, onBlur, onKeyDown, ...props }: CommitProps<number | null> & { unit?: string; digits?: number; limits?: Step; strict?: boolean }) {
  const bad = (s: string) => { const v = parseNumber(s); return !!strict && (v == null || (!!limits && (v < limits.min || v > limits.max))) }
  const { reset, begin, wrong, ...draft } = useDraft<number | null>(
    value,
    (v) => (v === null ? "" : v.toLocaleString("ja-JP", { minimumFractionDigits: digits, maximumFractionDigits: digits ?? 6 })),
    (s) => (bad(s) ? undefined : parseNumber(s)),
    onChange,
    {
      onFocus, onBlur,
      onKeyDown: (e) => {
        const up = { ArrowUp: 1, ArrowDown: -1 }[e.key]
        if (limits && up && !isComposing(e)) { e.preventDefault(); begin(); reset(); onChange(stepBy(value, up * (e.shiftKey ? 10 : 1), limits)) }
        onKeyDown?.(e)
      },
    },
    bad,
  )
  return (
    <span className="relative flex w-full">
      <Input inputMode="decimal" {...props} {...draft} aria-invalid={wrong || props["aria-invalid"]}
        style={unit ? { paddingRight: `calc(${unitWidth(unit)}em + 1.25rem)`, ...style } : style} className={cn("text-right", className)} />
      {unit && <span aria-hidden className="pointer-events-none absolute inset-y-0 right-2 flex items-center text-text-muted">{unit}</span>}
      {wrong && <span role="alert" className="absolute right-0 top-full z-menu mt-1 whitespace-nowrap rounded-control border border-danger bg-raised px-2 py-1 text-danger shadow-overlay">{limits ? `${limits.min.toLocaleString("ja-JP")}〜${limits.max.toLocaleString("ja-JP")}` : "数値"}を入力</span>}
    </span>
  )
}

/** 増減のボタンが付いた数値。1つずつ数えて合わせる個数や回数に使う。押し続けると連続して変わる */
export function Stepper({ value, onChange, unit, limits, disabled, ...props }: { id?: string; "aria-label"?: string; "aria-invalid"?: true; "aria-describedby"?: string; value: number | null; onChange: (v: number) => void; unit?: string; limits: Step; disabled?: boolean }) {
  const now = useRef(value), timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  now.current = value
  const stop = () => clearTimeout(timer.current)
  useEffect(() => stop, [])
  const step = (d: number) => { const v = stepBy(now.current, d, limits); if (v !== now.current) { now.current = v; onChange(v) } }
  const button = (d: 1 | -1, name: string, icon: ReactNode) => (
    <button
      type="button" tabIndex={-1} aria-label={name} disabled={disabled || (value !== null && (d > 0 ? value >= limits.max : value <= limits.min))}
      onPointerDown={(e) => { if (e.button !== 0) return; e.preventDefault(); step(d); const repeat = () => { step(d); timer.current = setTimeout(repeat, 60) }; timer.current = setTimeout(repeat, 400) }}
      onPointerUp={stop} onPointerLeave={stop} onPointerCancel={stop} onClick={(e) => { if (e.detail === 0) step(d) }}
      className={cn("absolute inset-y-px flex w-control items-center justify-center text-text-muted transition-colors hover:bg-hover hover:text-text active:bg-border disabled:cursor-not-allowed disabled:bg-transparent disabled:text-text-disabled", d > 0 ? "right-px rounded-r-control border-l border-border" : "left-px rounded-l-control border-r border-border")}
    >{icon}</button>
  )
  return (
    <span className="relative flex w-full">
      <NumberInput {...props} strict limits={limits} disabled={disabled} value={value} onChange={(v) => v !== null && onChange(v)} style={{ paddingRight: `calc(${unitWidth(unit ?? "")}em + 2.75rem)` }} className={cn("pl-8", !unit && "text-center")} />
      {unit && <span aria-hidden className={cn("pointer-events-none absolute inset-y-0 right-8 flex items-center pr-2", disabled ? "text-text-disabled" : "text-text-muted")}>{unit}</span>}
      {button(-1, "減らす", <Minus className="size-4" aria-hidden />)}{button(1, "増やす", <Plus className="size-4" aria-hidden />)}
    </span>
  )
}

/** 時刻。「930」「9時30分」も受け付け、確定時に HH:mm へ揃える */
export function TimeInput({ value, onChange, ...props }: CommitProps<string | null>) {
  const { reset: _, begin: _b, wrong: _w, ...input } = useDraft<string | null>(value, (v) => v ?? "", parseTime, onChange, props)
  return <Input inputMode="numeric" {...props} {...input} />
}

/** 日付。「3/5」や「20270305」も受け付け、確定時に YYYY/MM/DD へ揃える */
export function DateInput({ value, onChange, ...props }: CommitProps<string | null>) {
  const { reset: _, begin: _b, wrong: _w, ...input } = useDraft<string | null>(value, (v) => v ?? "", parseDate, onChange, props)
  return <Input inputMode="numeric" {...props} {...input} />
}

/** 一覧の絞り込み。/ で移動し、入力のたびに反映し、Escで消す。変換中の文字では絞り込まない */
export function SearchInput({ label, value, onChange, className }: { label: string; value: string; onChange: (v: string) => void; className?: string }) {
  const ref = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState(value)
  const composing = useRef(false)
  useEffect(() => { if (!composing.current) setDraft(value) }, [value])
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || isEditing(e.target) || document.querySelector('[role="dialog"]')) return
      e.preventDefault()
      ref.current?.select()
    }
    addEventListener("keydown", onKey)
    return () => removeEventListener("keydown", onKey)
  }, [])
  const clear = () => { setDraft(""); onChange(""); ref.current?.focus() }
  return (
    <span className={cn("relative flex w-field-lg", className)}>
      <Search className="pointer-events-none absolute inset-y-0 left-2 my-auto size-4 text-text-muted" aria-hidden />
      <Input
        ref={ref}
        type="text"
        role="searchbox"
        aria-label={label}
        title={label}
        value={draft}
        className="px-8"
        onChange={(e) => { setDraft(e.target.value); if (!composing.current) onChange(e.target.value) }}
        onCompositionStart={() => { composing.current = true }}
        onCompositionEnd={(e) => { composing.current = false; onChange(e.currentTarget.value) }}
        onKeyDown={(e: KeyboardEvent) => { if (e.key === "Escape" && !isComposing(e) && draft) { e.stopPropagation(); clear() } }}
      />
      {draft ? (
        <button type="button" aria-label="検索語を削除" onClick={clear} className="press absolute inset-y-0 right-0 flex w-control items-center justify-center rounded-control hover:bg-hover">
          <X className="size-4" aria-hidden />
        </button>
      ) : <span aria-hidden className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-text-muted">/</span>}
    </span>
  )
}

export function Textarea({ className, ...props }: ComponentProps<"textarea">): ReactNode {
  return <textarea rows={4} {...props} className={cn(box, "h-auto resize-y py-1 read-only:resize-none disabled:resize-none", className)} />
}

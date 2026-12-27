import { ChevronDown, ChevronUp, X } from "lucide-react"
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react"
import { startDrag } from "@ui/lib/drag"
import { restoreFocus, usePersistentState, useThumb } from "@ui/lib/hooks"
import { cn } from "@ui/lib/utils"
import { IconButton } from "../button"

/**
 * 画面の骨格。1段目に画面名、表示の切り替え、操作。2段目に、中身を絞る、並べるための道具。
 * どの画面でも操作の位置を変えない。残りすべてを作業領域にする。
 */
export function Page({ title, tabs, actions, tools, children }: { title: string; tabs?: ReactNode; actions?: ReactNode; tools?: ReactNode; children: ReactNode }) {
  useEffect(() => { document.title = title }, [title])
  return (
    <main className="relative my-2 mr-2 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-overlay border border-border bg-surface">
      <header className="flex h-bar shrink-0 items-center gap-4 border-b border-border pl-6 pr-3">
        <h1 className="whitespace-nowrap text-heading font-bold">{title}</h1>
        {tabs}
        <div className="ml-auto flex items-center gap-2">{actions}</div>
      </header>
      {tools && <div className="flex min-h-bar shrink-0 flex-wrap items-center gap-2 border-b border-border py-2 pl-4 pr-3">{tools}</div>}
      <div className="relative flex min-h-0 flex-1">{children}</div>
    </main>
  )
}

/** 同じデータの見せ方を切り替える。画面名のすぐ右に置く */
export function Tabs<T extends string>({ label, value, onChange, options }: { label: string; value: T; onChange: (v: T) => void; options: { value: T; label: string }[] }) {
  const [root, thumb] = useThumb<HTMLDivElement>(value)
  return (
    <div ref={root} role="tablist" aria-label={label} className="relative flex">
      {thumb && <span aria-hidden style={thumb} className="thumb rounded-control bg-hover" />}
      {options.map((o) => (
        <button
          key={o.value} type="button" role="tab" data-thumb={o.value} aria-selected={o.value === value} tabIndex={o.value === value ? 0 : -1}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => {
            const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
            if (!d) return
            const next = options[(options.indexOf(o) + d + options.length) % options.length]
            onChange(next.value)
            root.current?.querySelector<HTMLElement>(`[data-thumb="${next.value}"]`)?.focus()
          }}
          className={cn("relative h-control whitespace-nowrap rounded-control px-3 transition-colors hover:text-text", o.value === value ? "text-text" : "text-text-muted")}
        >{o.label}</button>
      ))}
    </div>
  )
}

/**
 * 右側の詳細。一覧を見たまま、開いたまま次の行へ移れる。左端をドラッグして幅を変える。
 * Esc で閉じ、上下のボタンか一覧の ↑↓ で前後の対象へ移る。
 * 閉じると、開いていた対象へフォーカスが戻る。Grid は自分で受け取る。図などは、開いている対象の要素に data-opened を付ける。
 */
export function Inspector({ title, onClose, onStep, children }: { title: string; onClose: () => void; onStep?: (d: 1 | -1) => void; children: ReactNode }) {
  const [width, setWidth] = usePersistentState("inspector", 400)
  const aside = useRef<HTMLElement>(null), back = useRef<HTMLElement | SVGElement | null>(null)
  // 開いたまま一覧と図を切り替えることがあるので、戻り先は閉じる直前にも探し直す
  const find = () => { back.current = document.querySelector<HTMLElement | SVGElement>("[data-opened]") ?? back.current }
  const close = () => { find(); onClose() }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector('[role="dialog"]')) close() }
    addEventListener("keydown", onKey)
    return () => removeEventListener("keydown", onKey)
  }, [onClose])
  useLayoutEffect(find)
  useLayoutEffect(() => {
    const el = aside.current, opener = document.activeElement as HTMLElement | null
    back.current ??= opener
    return () => {
      if (!el?.contains(document.activeElement)) return
      const to = back.current
      requestAnimationFrame(() => restoreFocus(to?.isConnected ? to : opener))
    }
  }, [])
  return (
    <aside ref={aside} aria-label={title} style={{ width }} className="absolute inset-y-0 right-0 z-drawer flex max-w-full shrink-0 animate-slide-right flex-col border-l border-border bg-surface shadow-overlay md:relative md:shadow-none">
      <span
        role="separator" aria-orientation="vertical" aria-label="詳細の幅" aria-valuenow={width} aria-valuemin={320} aria-valuemax={640} tabIndex={0}
        onPointerDown={(e) => { const from = width; startDrag(e, { onMove: ({ dx }) => setWidth(Math.min(640, Math.max(320, from - dx))) }) }}
        onKeyDown={(e) => { const d = { ArrowLeft: 16, ArrowRight: -16 }[e.key]; if (d) setWidth(Math.min(640, Math.max(320, width + d))) }}
        className="absolute inset-y-0 -left-1 z-sticky w-2 cursor-col-resize touch-none border-r-2 border-transparent transition-colors hover:border-brand"
      />
      <header className="flex min-h-bar shrink-0 items-center gap-1 border-b border-border py-2 pl-4 pr-2">
        <h2 className="min-w-0 flex-1 font-bold">{title}</h2>
        {onStep && <><IconButton label="前へ" onClick={() => onStep(-1)}><ChevronUp aria-hidden /></IconButton><IconButton label="次へ" onClick={() => onStep(1)}><ChevronDown aria-hidden /></IconButton></>}
        <IconButton label="閉じる" keys="esc" onClick={close}><X aria-hidden /></IconButton>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </aside>
  )
}

/** ペインや画面の中の区画。枠ではなく余白と見出しで分ける */
export function Section({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="flex min-h-control items-center justify-between gap-2 pb-2">
        <h2 className="font-bold">{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  )
}

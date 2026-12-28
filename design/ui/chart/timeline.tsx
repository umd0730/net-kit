import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react"
import { startDrag } from "@ui/lib/drag"
import { formatTime, formatTimeSec } from "@ui/lib/format"
import { useShortcut } from "@ui/lib/hooks"
import { linear, timeTicks } from "@ui/lib/scale"
import { cn } from "@ui/lib/utils"

/**
 * 時間軸の表示範囲。end が null の間は現在を追い続ける。
 * 拡大、移動、現在への追従を1か所で扱い、並んだすべての行に同じ範囲を渡す。
 */
export function useTimeView({ clock, start, initial, min }: { clock: number; start: number; initial: number; min: number }) {
  const [state, setState] = useState<{ span: number; end: number | null }>({ span: initial, end: null })
  const px = state.span / 1200 // 1画素に満たない移動では描き直さない
  const now = Math.ceil(clock / px) * px
  const to = state.end ?? now, from = to - state.span
  const show = (f: number, t: number) => {
    const span = Math.min(now - start, Math.max(min, t - f)), end = Math.min(now, Math.max(start + span, t))
    setState({ span, end: end >= now - px ? null : end })
  }
  const zoom = (k: number, center = state.end === null ? to : (from + to) / 2) => show(center - (center - from) * k, center + (to - center) * k)
  return { from, to, span: state.span, following: state.end === null, show, zoom, pan: (dt: number) => show(from + dt, to + dt), follow: (span = state.span) => setState({ span, end: null }) }
}
export type TimeView = ReturnType<typeof useTimeView>

/**
 * 時間軸で並べる行の土台。左に名前、右に集計、間に同じ時間軸の図を置く。
 * ドラッグで拡大、ダブルクリックで戻す。目盛りのドラッグ、横スクロール、←→ で移動、Ctrl + ホイールで拡大縮小。
 */
export function Timeline({ view, home, left, right, width, corner, rightHead, cursor, onCursor, children }: {
  view: TimeView
  /** ダブルクリックと 0 で戻る範囲 */
  home: number
  left: number; right: number
  /** 図の部分の幅 */
  width: number
  corner?: ReactNode; rightHead?: ReactNode
  cursor: number | null; onCursor: (t: number | null) => void
  children: ReactNode
}) {
  const root = useRef<HTMLDivElement>(null)
  const [band, setBand] = useState<[number, number] | null>(null)
  const dragged = useRef(false)
  const x = useMemo(() => linear([view.from, view.to], [0, width]), [view.from, view.to, width])
  const marks = useMemo(() => timeTicks(view.from, view.to, Math.max(2, Math.floor(width / 88))), [view.from, view.to, width])
  const at = (clientX: number) => clientX - root.current!.getBoundingClientRect().left - left
  const latest = useRef(view)
  latest.current = view

  useShortcut("+", () => view.zoom(0.5, cursor ?? undefined))
  useShortcut("-", () => view.zoom(2, cursor ?? undefined))
  useShortcut("0", () => view.follow(home))
  useEffect(() => {
    const el = root.current!
    const onWheel = (e: WheelEvent) => {
      const v = latest.current, w = el.clientWidth - left - right, p = at(e.clientX)
      if (p < 0 || p > w) return
      if (e.ctrlKey || e.metaKey) { e.preventDefault(); v.zoom(Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * 0.006), v.from + (p / w) * v.span) }
      else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) { e.preventDefault(); v.pan(((e.deltaX || e.deltaY) / w) * v.span) }
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [left, right])

  const select = (e: PointerEvent<HTMLElement>) => {
    const p = at(e.clientX)
    if (p < 0 || p > width) return
    let range: [number, number] | null = null
    startDrag(e, {
      onStart: () => { dragged.current = true },
      onMove: ({ x: cx }) => { const q = Math.min(width, Math.max(0, at(cx))); range = [Math.min(p, q), Math.max(p, q)]; setBand(range) },
      onEnd: () => { setBand(null); if (range && range[1] - range[0] > 6) view.show(x.invert(range[0]), x.invert(range[1])) },
      onCancel: () => setBand(null),
    })
  }
  const pan = (e: PointerEvent<HTMLElement>) => {
    const { from, to, span } = view
    startDrag(e, { onMove: ({ dx }) => view.show(from - (dx / width) * span, to - (dx / width) * span) })
  }
  const label = marks.step < 60_000 ? formatTimeSec : formatTime
  const cx = cursor === null ? null : x(cursor)
  return (
    <div
      ref={root} className="focus-inset relative" role="group" aria-label="時間軸" tabIndex={0}
      onKeyDown={(e) => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d) { e.preventDefault(); view.pan(d * view.span * (e.shiftKey ? 1 : 0.1)) } }}
      onPointerMove={(e) => { const p = at(e.clientX); onCursor(p >= 0 && p <= width ? x.invert(p) : null) }}
      onPointerLeave={() => onCursor(null)}
      onPointerDownCapture={() => { dragged.current = false }}
      // ドラッグの終わりに、下にある帯を押したことにしない
      onClickCapture={(e) => { if (dragged.current) { e.stopPropagation(); e.preventDefault(); dragged.current = false } }}
    >
      <div className="sticky top-0 z-sticky flex h-row border-b border-border-strong bg-surface text-text-muted">
        <div style={{ width: left }} className="flex shrink-0 items-center px-4">{corner}</div>
        <div style={{ width }} onPointerDown={pan} onDoubleClick={() => view.follow(home)} className="relative shrink-0 cursor-grab touch-none select-none overflow-hidden text-axis">
          {marks.values.map((t) => {
            const d = new Date(t), midnight = d.getHours() + d.getMinutes() + d.getSeconds() === 0
            return <span key={t} style={{ left: x(t) }} className={cn("absolute inset-y-0 flex -translate-x-1/2 items-center whitespace-nowrap", midnight && "font-bold text-text", (x(t) < 20 || x(t) > width - 20) && "invisible")}>{midnight ? `${d.getMonth() + 1}/${d.getDate()}` : label(d)}</span>
          })}
          {cx !== null && <span style={{ left: Math.min(width - 28, Math.max(28, cx)) }} className="absolute inset-y-1 flex -translate-x-1/2 items-center whitespace-nowrap rounded-control bg-primary px-2 text-on-primary">{(view.span < 2 * 3_600_000 ? formatTimeSec : formatTime)(new Date(cursor!))}</span>}
        </div>
        <div style={{ width: right }} className="flex shrink-0 items-center justify-end pr-4">{rightHead}</div>
      </div>
      <div className="relative" onPointerDown={select} onDoubleClick={(e) => { const p = at(e.clientX); if (p >= 0 && p <= width) view.follow(home) }}>
        {marks.values.map((t) => <span key={t} aria-hidden style={{ left: left + x(t) }} className="pointer-events-none absolute inset-y-0 border-l border-border" />)}
        <div className="relative">{children}</div>
        {cx !== null && <span aria-hidden style={{ left: left + cx }} className="pointer-events-none absolute inset-y-0 z-cursor border-l border-text" />}
        {band && <span aria-hidden style={{ left: left + band[0], width: band[1] - band[0] }} className="pointer-events-none absolute inset-y-0 z-cursor border-x border-brand"><span className="absolute inset-0 bg-brand opacity-20" /></span>}
      </div>
    </div>
  )
}

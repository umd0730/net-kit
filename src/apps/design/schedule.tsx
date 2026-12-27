import { useRef, useState } from "react"
import { startDrag } from "@ui/lib/drag"
import { formatDate } from "@ui/lib/format"
import { useWidth } from "@ui/lib/hooks"
import { fromDay, linear, toDay, weekday } from "@ui/lib/scale"
import { cn } from "@ui/lib/utils"
import { lateDays, units, useDesign, type Part } from "./store"

const LEFT = 400
const month = (d: number) => fromDay(d).slice(0, 7)
const short = (d: number) => { const [, m, day] = fromDay(d).split("/").map(Number); return `${m}/${day}` }

/**
 * 納期を日付の軸に並べる。組立開始の線を動かすと、間に合わない部品がその場で変わる。
 * 納期の端をつかむと、その部品の納期を変えられる。未定の行は、日付の位置を押すと決まる。
 */
export function Schedule({ parts }: { parts: Part[] }) {
  const { history: h, start, setStart: changeStart, update, parts: all } = useDesign()
  const [ref, full] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<{ id: string; day: number } | null>(null)
  const [held, setHeld] = useState<{ from: number; to: number } | null>(null)
  const today = toDay(formatDate(new Date())), first = toDay(start)
  const dues = all.flatMap((p) => (p.due ? [toDay(p.due)] : []))
  const last = Math.max(first, ...dues)
  // ドラッグ中に軸を伸び縮みさせると、つかんだ点がずれる
  const domain = held ?? { from: Math.min(today - 5, ...dues.map((d) => d - 3)), to: last + 24 }
  const width = Math.max(200, full - LEFT), x = linear([domain.from, domain.to], [0, width]), unit = x(domain.from + 1)
  const days = Array.from({ length: domain.to - domain.from + 1 }, (_, i) => domain.from + i)
  // 新しく決めるのは今日以降。もともと今日より前の納期は、動かしても元の日付まで戻せる
  const floors = useRef(new Map<string, number>())
  for (const p of all) if (p.due) floors.current.set(p.id, Math.min(today, toDay(p.due), floors.current.get(p.id) ?? today))
  const clamp = (d: number, floor = today) => Math.min(domain.to, Math.max(floor, Math.round(d)))
  const setDue = (id: string, day: number, tag?: string) => update((l) => l.map((p) => (p.id === id ? { ...p, due: fromDay(day) } : p)), tag)

  const pull = (e: React.PointerEvent<HTMLElement>, from: number, apply: (day: number) => void, floor = today) => {
    e.preventDefault(); e.stopPropagation()
    e.currentTarget.focus()
    setHeld(domain)
    const end = () => { setHeld(null); h.seal() }
    startDrag(e, { onMove: ({ dx }) => apply(clamp(from + dx / unit, floor)), onEnd: end, onCancel: () => { apply(from); end() } })
  }
  const nudge = (from: number, apply: (day: number) => void, floor = today) => (e: React.KeyboardEvent) => {
    const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
    if (d) { e.preventDefault(); apply(Math.max(floor, from + d * (e.shiftKey ? 7 : 1))) }
  }
  const setStart = (day: number) => changeStart(fromDay(day), "start")
  return (
    <div className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
      <div ref={ref} className="relative">
        <div className="sticky top-0 z-sticky flex h-bar border-b border-border-strong bg-surface text-axis text-text-muted">
          <div style={{ width: LEFT }} className="shrink-0 border-r border-border" />
          <div className="relative flex-1 overflow-hidden">
            {days.filter((d) => weekday(d) === 1).map((d, i, l) => (
              <span key={d} style={{ left: x(d) }} className="absolute bottom-1 pl-1">
                {(i === 0 ? month(l[1]) === month(d) : month(l[i - 1]) !== month(d)) && <b className="block text-text">{month(d)}</b>}{short(d)}
              </span>
            ))}
          </div>
        </div>
        <div className="relative">
          <div aria-hidden style={{ left: LEFT }} className="pointer-events-none absolute inset-y-0 right-0 overflow-hidden">
            {days.map((d) => weekday(d) === 6 && <span key={d} style={{ left: x(d), width: unit * 2 }} className="absolute inset-y-0 bg-bg" />)}
            <span style={{ left: x(today) }} className="absolute inset-y-0 border-l border-dashed border-text-muted" />
          </div>
          {units.map((u) => {
            const rows = parts.filter((p) => p.unit === u)
            return rows.length > 0 && (
              <section key={u} aria-label={u} className="relative">
                <h2 className="flex h-row items-center gap-2 border-b border-border bg-bg pl-6 font-bold">{u}<span className="font-normal text-text-muted">{rows.length}</span></h2>
                {rows.map((p) => {
                  const due = p.due ? toDay(p.due) : null, late = lateDays(p, start)
                  return (
                    <div key={p.id} className="flex h-row border-b border-border">
                      <div style={{ width: LEFT }} className="flex shrink-0 items-center justify-between gap-4 border-r border-border bg-surface pl-6 pr-3">
                        <span className="truncate" title={p.name}>{p.name || p.drawing}</span><span className="max-w-field-sm shrink-0 truncate text-text-muted" title={p.supplier}>{p.supplier || "未定"}</span>
                      </div>
                      <div
                        className={cn("relative flex-1", due === null && "cursor-copy")}
                        onPointerMove={due === null ? (e) => setHover({ id: p.id, day: clamp(Math.floor(x.invert(e.clientX - e.currentTarget.getBoundingClientRect().left))) }) : undefined}
                        onPointerLeave={() => setHover(null)}
                        onClick={due === null ? () => { if (hover) { setDue(p.id, hover.day); setHover(null) } } : undefined}
                      >
                        {due !== null && (
                          <>
                            <span aria-hidden style={{ left: x(Math.min(today, due)), width: x(due + 1) - x(Math.min(today, due)) }} className="absolute inset-y-2 rounded-mark bg-border-strong" />
                            {late > 0 && <span aria-hidden style={{ left: x(first), width: x(due + 1) - x(first) }} className="absolute inset-y-2 rounded-r-mark bg-state-call" />}
                            {/* 日程の棒の端をつかんで、納期を動かす */}
                            <button
                              type="button" role="slider" aria-label={`${p.name}の納期`} aria-valuenow={due} aria-valuemin={floors.current.get(p.id)} aria-valuemax={domain.to} aria-valuetext={`${p.due}${late ? ` ${late}日超過` : ""}`}
                              style={{ left: x(due + 1) - 8 }} onPointerDown={(e) => pull(e, due, (d) => setDue(p.id, d, `due-${p.id}`), floors.current.get(p.id))} onKeyDown={nudge(due, (d) => setDue(p.id, d, `due-${p.id}`), floors.current.get(p.id))}
                              className="group/end absolute inset-y-1 flex w-3 cursor-ew-resize touch-none items-center justify-center rounded-mark"
                            ><span className="h-full border-l-2 border-text-muted transition-colors group-hover/end:border-brand group-focus-visible/end:border-brand" /></button>
                            <span style={{ left: x(due + 1) + 8 }} className={cn("pointer-events-none absolute inset-y-0 flex items-center whitespace-nowrap", late && "font-bold text-warning")}>{short(due)}{late > 0 && ` ${late}日超過`}</span>
                          </>
                        )}
                        {due === null && (hover?.id === p.id
                          ? <span style={{ left: x(hover.day) }} className="pointer-events-none absolute inset-y-2 flex items-center border-l-2 border-brand pl-2 text-brand">{short(hover.day)}</span>
                          : <span style={{ left: x(today) + 8 }} className="pointer-events-none absolute inset-y-0 flex items-center text-text-muted">未定</span>)}
                      </div>
                    </div>
                  )
                })}
              </section>
            )
          })}
          {/* 組立開始の線をつかんで動かす。間に合わない部品がその場で変わる */}
          <div
            role="slider" tabIndex={0} aria-label="組立開始" aria-valuenow={first} aria-valuemin={today} aria-valuemax={domain.to} aria-valuetext={start}
            style={{ left: LEFT + x(first) - 8 }} onPointerDown={(e) => pull(e, first, setStart)} onKeyDown={nudge(first, setStart)}
            className="group/start absolute inset-y-0 z-cursor flex w-4 cursor-ew-resize touch-none justify-center"
          >
            <span className="h-full border-l-2 border-text transition-colors group-hover/start:border-brand" />
            <span className="absolute left-1/2 top-1 whitespace-nowrap rounded-control bg-primary px-2 text-on-primary">組立開始 {short(first)}</span>
          </div>
        </div>
      </div>
    </div>
  )
}

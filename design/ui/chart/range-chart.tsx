import { useState } from "react"
import { startDrag } from "@ui/lib/drag"
import { formatInt } from "@ui/lib/format"
import { useWidth } from "@ui/lib/hooks"
import { linear } from "@ui/lib/scale"
import { cn } from "@ui/lib/utils"

export interface Bar { label: string; actual: number | null; target: number }
export type Range = [number, number]
const HEIGHT = 240, TOP = 28, BOTTOM = 28

/**
 * 月ごとの実績（棒）と比較対象（横線）。押すとその月、横にドラッグすると期間を選ぶ。
 * 値は棒の先の内側に書き、縦の目盛りは置かない。比較対象の名前は、最初の線の上に書く。
 */
export function RangeChart({ label, targetName, data, range, onRange, onHover }: { label: string; targetName: string; data: Bar[]; range: Range; onRange: (r: Range) => void; onHover: (i: number | null) => void }) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const last = data.findLastIndex((d) => d.actual !== null)
  const all = data.flatMap((d) => [d.target, d.actual ?? 0]), min = Math.min(0, ...all)
  const y = linear([min, Math.max(...all)], [HEIGHT - BOTTOM - (min < 0 ? 16 : 0), TOP])
  const step = width / data.length, bar = Math.min(56, step * 0.6)
  const at = (clientX: number) => Math.min(data.length - 1, Math.max(0, Math.floor((clientX - ref.current!.getBoundingClientRect().left) / step)))
  const point = (i: number | null) => { if (i !== hover) { setHover(i); onHover(i) } }
  const select = (e: React.PointerEvent<SVGSVGElement>) => {
    const from = Math.min(last, at(e.clientX)), old = range
    onRange([from, from])
    startDrag(e, { onMove: ({ x }) => { const to = Math.min(last, at(x)); onRange([Math.min(from, to), Math.max(from, to)]) }, onCancel: () => onRange(old) })
  }
  return (
    <div ref={ref} className="relative" style={{ height: HEIGHT }}>
      {width > 0 && (
        <svg
          width={width} height={HEIGHT} role="slider" tabIndex={0} aria-label={label} aria-valuemin={0} aria-valuemax={last} aria-valuenow={range[1]}
          aria-valuetext={`${data[range[0]].label}${range[1] > range[0] ? `から${data[range[1]].label}` : ""}`}
          className="morph block cursor-pointer touch-none select-none"
          onPointerDown={select} onPointerMove={(e) => point(at(e.clientX))} onPointerLeave={() => point(null)}
          onKeyDown={(e) => {
            const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]
            if (!d) return
            e.preventDefault()
            const to = Math.min(last, Math.max(0, range[1] + d))
            onRange(e.shiftKey ? [Math.min(range[0], to), to] : [to, to])
          }}
        >
          <rect x={step * range[0]} width={step * (range[1] - range[0] + 1)} y="0" height={HEIGHT} rx="6" className="fill-selected" />
          {data.map((d, i) => {
            const cx = step * (i + 0.5), on = i >= range[0] && i <= range[1], a = d.actual
            return (
              <g key={d.label}>
                {a !== null && <rect x={cx - bar / 2} width={bar} y={Math.min(y(0), y(a))} height={Math.max(1, Math.abs(y(a) - y(0)))} className={on ? "fill-brand" : hover === i ? "fill-border-control" : "fill-border-strong"} />}
                <line x1={cx - bar / 2 - 6} x2={cx + bar / 2 + 6} y1={y(d.target)} y2={y(d.target)} strokeWidth="4" className={on ? "stroke-selected" : "stroke-surface"} />
                <line x1={cx - bar / 2 - 6} x2={cx + bar / 2 + 6} y1={y(d.target)} y2={y(d.target)} strokeWidth="2" className={a === null ? "stroke-border-control" : "stroke-text"} />
                {i === 0 && <text x={cx} y={y(Math.max(d.target, a ?? 0)) - 8} textAnchor="middle" className="fill-text text-body">{targetName}</text>}
                {a !== null && step > 44 && <Value x={cx} y={y(a)} target={y(d.target)} base={y(0)} on={on}>{formatInt(a)}</Value>}
                <text x={cx} y={HEIGHT - 8} textAnchor="middle" className={cn("text-body", on ? "fill-text font-bold" : hover === i ? "fill-text" : "fill-text-muted")}>{d.label}</text>
              </g>
            )
          })}
        </svg>
      )}
    </div>
  )
}

/** 棒の値。棒の先の内側に書き、比較対象の線と重なるときは線の下へずらす。棒が短ければ、外に書く */
function Value({ x, y, target, base, on, children }: { x: number; y: number; target: number; base: number; on: boolean; children: string }) {
  const down = y <= base, line = target > y - 4 && target < y + 24 ? target : y
  const inside = Math.abs(base - line) > 28
  const at = inside ? (down ? line + 20 : line - 8) : down ? Math.min(y, target) - 8 : Math.max(y, target) + 20
  return <text x={x} y={at} textAnchor="middle" className={cn("text-body", inside && on ? "fill-surface font-bold" : "fill-text", on && "font-bold")}>{children}</text>
}

import { useState, type CSSProperties, type ReactNode } from "react"
import { stepBy } from "@ui/input"
import { startDrag } from "@ui/lib/drag"
import { useSize } from "@ui/lib/hooks"
import { cn } from "@ui/lib/utils"
import { ranges, type Conditions, type NumericKey } from "./cylinder"

const scales = [50, 100, 200, 500, 1000, 2000]
const nice = (v: number) => scales.find((s) => v <= s) ?? 2000

/**
 * 寸法を直接動かせる図。ワークをつかんで動かすとストロークが変わる。
 * 数値を押すと、その入力欄へ移る。入力中の項目は、図の該当箇所の色が変わる。
 */
export function CylinderDrawing({ c, bore, focus, position, onStroke, onStrokeEnd, onField }: {
  c: Conditions; bore: number
  focus: NumericKey | null
  /** 0が後退端、1が前進端 */
  position: number
  onStroke: (v: number) => void; onStrokeEnd: () => void
  onField: (k: NumericKey) => void
}) {
  const [ref, { width, height }] = useSize<HTMLDivElement>()
  // ドラッグ中に縮尺を変えると、つかんだ点がポインタから離れる
  const [held, setHeld] = useState<number | null>(null)
  const v = c.vertical, stroke = c.stroke ?? 0, dragging = held !== null
  const length = v ? height : width, axis = Math.max(width / 2, 148) // 垂直のときの中心。左に寸法の文字が入る幅を残す
  const side = 40 + 32 * Math.cbrt((c.mass ?? 0) / 2000), tube = 32 + 40 * ((bore - 32) / 93)
  const PAD = 40, HEAD = 28, NECK = 16
  const range = Math.max(held ?? 0, nice(stroke))
  const k = Math.max(0.01, (length - PAD * 2 - HEAD - NECK - side) / 2 / range)
  const s = stroke * k, out = s * position
  const front = s + HEAD + NECK // 後退端でのワークの手前の面
  const line = (...keys: NumericKey[]) => (focus && keys.includes(focus) ? "stroke-brand" : "stroke-text")
  const wide = Math.max(side, tube) / 2 + 36
  // 図の座標（軸方向、軸に直角の方向）を画面の座標に直す
  const used = 2 * s + HEAD + NECK + side, start = v ? height - Math.max(PAD, (height - used) / 2) : Math.max(PAD, (width - used) / 2)
  const place = (u: number, w: number): CSSProperties => (v ? { left: axis + w, top: start - u } : { left: start + u, top: height / 2 + w })

  const grab = (e: React.PointerEvent<SVGGElement>) => {
    setHeld(range)
    const end = () => { setHeld(null); onStrokeEnd() }
    startDrag(e, { onMove: ({ dx, dy }) => onStroke(stepBy(stroke + (v ? -dy : dx) / (2 * k), 0, ranges.stroke)), onEnd: end, onCancel: () => { onStroke(stroke); end() }, threshold: 0 })
  }
  const label = (key: NumericKey, u: number, w: number, className: string, text: ReactNode) => (
    // ui-original: 図の寸法。押すと、その寸法の入力欄へ移る
    <button type="button" tabIndex={-1} onClick={() => onField(key)} style={place(u, w)} className={cn("absolute whitespace-nowrap rounded-control bg-surface px-1 transition-colors hover:bg-hover", focus === key && "font-bold text-brand", className)}>{text}</button>
  )
  return (
    <div ref={ref} className="relative min-h-0 flex-1 overflow-hidden">
      {width > 0 && height > 0 && (
        <>
          <svg width={width} height={height} role="group" aria-label={`${v ? "垂直" : "水平"}に取り付けた内径${bore}のシリンダ`} className={cn("block", !dragging && position === 1 && "morph")}>
            <g transform={v ? `translate(${axis} ${start}) rotate(-90)` : `translate(${start} ${height / 2})`} fill="none">
              {/* 取付面 */}
              <path d={`M0 ${-wide}V${wide}`} strokeWidth="2" className="stroke-text" />
              <path d={Array.from({ length: Math.floor((wide * 2) / 10) }, (_, i) => `M0 ${-wide + i * 10 + 10}l-8 -8`).join("")} className="stroke-text-muted" />
              {/* チューブ */}
              <rect x="0" y={-tube / 2} width={s + HEAD} height={tube} className="fill-bg stroke-text" />
              <rect x="0" y={-tube / 2 - 4} width="12" height={tube + 8} className="fill-surface stroke-text" />
              <rect x={s + HEAD - 12} y={-tube / 2 - 4} width="12" height={tube + 8} className="fill-surface stroke-text" />
              {/* 圧力が入る側 */}
              <rect x="12" y={-tube / 2 + 1} width={Math.max(0, out)} height={tube - 2} className={focus === "pressure" ? "fill-selected" : "fill-hover"} />
              <rect x={12 + out} y={-tube / 2 + 1} width="8" height={tube - 2} className="fill-text" />
              <rect x={20 + out} y={-tube / 8} width={s + HEAD + NECK - 20} height={tube / 4} className="fill-surface stroke-text" />
              {/* 後退端の位置 */}
              {out > 4 && <rect x={front} y={-side / 2} width={side} height={side} strokeDasharray="4 4" className="stroke-border-control" />}
              {!v && <path d={`M${front - 8} ${side / 2}H${front + s + side + 8}`} strokeWidth={focus === "friction" ? 2 : 1} className={line("friction")} />}
              {/* 寸法線 */}
              <path d={`M${front} ${-side / 2 - 4}V${-wide - 4}M${front + s} ${-side / 2 - 4}V${-wide - 4}`} className="stroke-border-control" />
              <path d={`M${front} ${-wide}H${front + s}m-6 -4 6 4 -6 4M${front + 6} ${-wide - 4}l-6 4 6 4`} strokeWidth={focus === "stroke" || dragging ? 2 : 1} className={dragging ? "stroke-brand" : line("stroke", "time")} />
              <path d={`M18 ${tube / 2 + 28}V${tube / 2 + 6}m-4 6 4 -6 4 6`} strokeWidth={focus === "pressure" ? 2 : 1} className={line("pressure")} />
              {/* 図の中の負荷をつかみ、動かした長さがストロークになる */}
              <g
                role="slider" tabIndex={0} aria-label="ストローク" aria-valuenow={stroke} aria-valuemin={ranges.stroke.min} aria-valuemax={ranges.stroke.max} aria-valuetext={`${stroke} mm`}
                onPointerDown={grab}
                onKeyDown={(e) => { const d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key]; if (d) { e.preventDefault(); onStroke(stepBy(stroke, d * (e.shiftKey ? 10 : 1), ranges.stroke)) } }}
                className={cn("group/load touch-none", v ? "cursor-ns-resize" : "cursor-ew-resize")}
              >
                <rect x={front + out} y={-side / 2} width={side} height={side} rx="2" strokeWidth={dragging || focus === "mass" ? 2 : 1} className={cn("transition-colors", dragging ? "fill-selected stroke-brand" : cn("fill-surface group-hover/load:fill-selected group-hover/load:stroke-brand", line("mass")))} />
                <path d={`M${front + out + side - 8} -8V8M${front + out + side - 12} -8V8`} className="stroke-text-muted" />
              </g>
            </g>
          </svg>
          {label("stroke", front + s / 2, -wide - 8, v ? "-translate-x-full -translate-y-full" : "-translate-x-1/2 -translate-y-full", <span className={cn("text-heading font-bold", dragging && "text-brand")}>{stroke.toLocaleString("ja-JP")} mm</span>)}
          {label("time", front + s / 2, -wide + (v ? -8 : 4), v ? "-translate-x-full" : "-translate-x-1/2", `${c.time} s`)}
          {label("mass", front + out + side / 2, side / 2 + 8, v ? "-translate-y-1/2" : "-translate-x-1/2", `${c.mass?.toLocaleString("ja-JP")} kg`)}
          {label("pressure", 18, tube / 2 + 32, v ? "-translate-y-1/2" : "-translate-x-1/2", `${c.pressure} MPa`)}
          <span style={place(v ? s * 0.7 : (s + HEAD) / 2, v ? tube / 2 + 12 : -tube / 2 - 8)} className={cn("pointer-events-none absolute whitespace-nowrap", v ? "-translate-y-1/2" : "-translate-x-1/2 -translate-y-full")}>{s > 60 && `内径${bore}`}</span>
        </>
      )}
    </div>
  )
}

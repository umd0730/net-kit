import { useState } from "react"
import { startDrag } from "@ui/lib/drag"
import { cn } from "@ui/lib/utils"
import { stepBy, type Step } from "./input"

/**
 * 量を棒の長さで見ながら動かす。target は比べる値（計画、標準）で、縦線で示す。
 * 正確な値は NumberInput と組にして入れる。ドラッグ中は目盛りの最大値を変えない。
 */
export function Slider({ label, value, max, limits, target, danger, text, onChange, onStart, onEnd, className }: {
  label: string; value: number
  /** 棒の右端の値 */
  max: number
  limits: Step; target?: number
  /** 限度を超えている */
  danger?: boolean
  /** 読み上げる値。単位を付ける */
  text?: string
  onChange: (v: number) => void; onStart?: () => void; onEnd?: () => void; className?: string
}) {
  const [held, setHeld] = useState(false)
  const at = (v: number) => `${Math.min(100, Math.max(0, (v / max) * 100))}%`
  return (
    <div
      role="slider" tabIndex={0} aria-label={label} aria-valuenow={value} aria-valuemin={limits.min} aria-valuemax={limits.max} aria-valuetext={text}
      className={cn("group/slider relative h-6 cursor-ew-resize touch-none rounded-control", className)}
      onKeyDown={(e) => {
        const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key]
        if (d) { e.preventDefault(); onChange(stepBy(value, d * (e.shiftKey ? 10 : 1), limits)) }
      }}
      onKeyUp={(e) => { if (e.key.startsWith("Arrow")) onEnd?.() }}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        const from = value, box = e.currentTarget.getBoundingClientRect()
        const to = (x: number) => onChange(stepBy(((x - box.left) / box.width) * max, 0, { ...limits, max: Math.min(limits.max, max) }))
        const end = () => { setHeld(false); onEnd?.() }
        // 先に入力欄から離れる。後で離れると、欄の確定がドラッグの途中に入り、1回の操作が2回分に分かれる
        e.currentTarget.focus({ focusVisible: false } as FocusOptions)
        setHeld(true); onStart?.(); to(e.clientX)
        startDrag(e, { threshold: 0, onMove: (d) => to(d.x), onEnd: end, onCancel: () => { onChange(from); end() } })
      }}
    >
      <span aria-hidden className="absolute inset-x-0 inset-y-2 rounded-mark bg-hover" />
      <span aria-hidden style={{ width: at(value) }} className={cn("absolute inset-y-2 left-0 rounded-mark", danger ? "bg-danger" : "bg-border-control")} />
      {target !== undefined && <span aria-hidden style={{ left: at(target) }} className="absolute inset-y-0 border-l-2 border-text" />}
      <span aria-hidden style={{ left: at(value) }} className={cn("absolute inset-y-1 w-3 -translate-x-1/2 rounded-mark border bg-raised shadow-control transition-colors group-hover/slider:border-brand", held ? "border-brand" : "border-border-control")} />
    </div>
  )
}

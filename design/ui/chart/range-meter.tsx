import { cn } from "@ui/lib/utils"

/** 今の値が管理値のどこにあるか。塗りは SignalChart と同じ範囲の面で、線が値。範囲の両側に、外れたときの余白を取る */
export function RangeMeter({ label, value, low, high, unit = "", className }: { label: string; value: number; low: number | null; high: number | null; unit?: string; className?: string }) {
  const span = low !== null && high !== null ? high - low : Math.abs(high ?? low ?? 1) * 0.4
  const from = (low ?? high! - span) - span * 0.25, to = (high ?? low! + span) + span * 0.25
  const at = (v: number) => Math.min(100, Math.max(0, ((v - from) / (to - from)) * 100))
  const out = (high !== null && value > high) || (low !== null && value < low)
  const a = low === null ? 0 : at(low), b = high === null ? 100 : at(high)
  return (
    <span role="meter" aria-label={label} aria-valuenow={value} aria-valuemin={low ?? undefined} aria-valuemax={high ?? undefined} aria-valuetext={`${value}${unit}${out ? " 範囲外" : ""}`} className={cn("relative block h-4 w-full rounded-mark bg-hover", className)}>
      <span aria-hidden style={{ left: `${a}%`, width: `${b - a}%` }} className={cn("absolute inset-y-0 border-border-control bg-range", low !== null && "border-l", high !== null && "border-r")} />
      <span aria-hidden style={{ left: `${at(value)}%` }} className={cn("absolute -inset-y-1 -translate-x-1/2 border-l-2", out ? "border-danger" : "border-brand")} />
    </span>
  )
}

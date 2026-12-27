import { X } from "lucide-react"
import { formatInt } from "@ui/lib/format"
import { DrawnCheck, IconButton } from "./button"

/** 件数がわかる処理の進み具合。3秒以上かかる処理に使う。終わるとチェックと件数だけになる */
export function Progress({ label, value, max, unit = "件", onCancel }: { label: string; value: number; max: number; unit?: string; onCancel?: () => void }) {
  const done = value >= max
  return (
    <div className="w-full">
      <div className="flex min-h-control items-center gap-2">
        <span className="flex min-w-0 flex-1 items-center gap-1">{done && <DrawnCheck className="shrink-0" />}<span className="truncate">{label}</span></span>
        <span className="whitespace-nowrap text-text-muted">{done ? `${formatInt(max)}${unit}` : `${formatInt(value)} / ${formatInt(max)}${unit}`}</span>
        {onCancel && !done && <IconButton label={`${label}を中止`} onClick={onCancel}><X aria-hidden /></IconButton>}
      </div>
      <div role="progressbar" aria-label={label} aria-valuenow={value} aria-valuemin={0} aria-valuemax={max} className="h-1 overflow-hidden rounded-mark bg-hover">
        <span style={{ width: `${Math.min(100, (value / max) * 100)}%` }} className="block h-full bg-text" />
      </div>
    </div>
  )
}

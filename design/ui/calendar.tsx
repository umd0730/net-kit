import { ChevronLeft, ChevronRight } from "lucide-react"
import { useEffect, useState } from "react"
import { formatDate } from "@ui/lib/format"
import { fromDay, toDay, weekday } from "@ui/lib/scale"
import { cn } from "@ui/lib/utils"
import { IconButton } from "./button"

const names = ["日", "月", "火", "水", "木", "金", "土"]

/** 日付を1回で選ぶ。mark は比較に使う日（組立開始など）。range は期間として塗る両端 */
export function Calendar({ value, mark, range, onPick, onHover }: { value: string | null; mark?: string | null; range?: [string, string] | null; onPick: (v: string) => void; onHover?: (v: string) => void }) {
  const today = formatDate(new Date())
  const month = (s: string) => `${s.slice(0, 7)}/01`
  const [first, setFirst] = useState(() => month(value ?? mark ?? today))
  useEffect(() => { if (value) setFirst(month(value)) }, [value])
  const start = toDay(first) - weekday(toDay(first))
  const move = (n: number) => { const d = new Date(Number(first.slice(0, 4)), Number(first.slice(5, 7)) - 1 + n, 1); setFirst(formatDate(d)) }
  return (
    <div className="p-2" onMouseDown={(e) => e.preventDefault()}>
      <div className="flex items-center justify-between pb-1 pl-2">
        <span className="font-bold">{first.slice(0, 7)}</span>
        <span className="flex">
          <IconButton label="前の月" onClick={() => move(-1)}><ChevronLeft aria-hidden /></IconButton>
          <IconButton label="次の月" onClick={() => move(1)}><ChevronRight aria-hidden /></IconButton>
        </span>
      </div>
      <div className="grid grid-cols-7 text-center">
        {names.map((n) => <span key={n} className="flex h-control items-center justify-center text-text-muted">{n}</span>)}
        {Array.from({ length: 42 }, (_, i) => {
          const s = fromDay(start + i), other = s.slice(0, 7) !== first.slice(0, 7)
          return (
            <button
              key={s} type="button" tabIndex={-1} aria-label={s} aria-pressed={range ? s >= range[0] && s <= range[1] : s === value}
              onPointerEnter={() => onHover?.(s)}
              onClick={() => onPick(s)}
              className={cn("h-control w-control rounded-control transition-colors hover:bg-hover", other && "text-text-muted", (i % 7 === 0 || i % 7 === 6) && "text-text-muted", s === today && "font-bold text-brand", s === mark && "border border-border-control", range && s >= range[0] && s <= range[1] && "rounded-none bg-selected hover:bg-selected", range && s === range[0] && "rounded-l-control", range && s === range[1] && "rounded-r-control", (range ? s === range[0] || s === range[1] : s === value) && "bg-primary font-bold text-on-primary hover:bg-primary-hover")}
            >{Number(s.slice(8))}</button>
          )
        })}
      </div>
    </div>
  )
}

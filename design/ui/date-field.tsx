import { CalendarDays } from "lucide-react"
import { useState, type ComponentProps } from "react"
import { formatDate, daysBetween } from "@ui/lib/format"
import { fromDay, toDay, weekday } from "@ui/lib/scale"
import { cn } from "@ui/lib/utils"
import { Button } from "./button"
import { Calendar } from "./calendar"
import { DateInput } from "./input"
import { Popover } from "./popover"

/** 打っても、カレンダーから選んでもよい日付 */
export function DateField({ className, mark, ...props }: ComponentProps<typeof DateInput> & { mark?: string | null }) {
  const [open, setOpen] = useState(false)
  return (
    <span className={cn("relative flex w-full", className)}>
      <DateInput {...props} className="pr-8" />
      <span className="absolute inset-y-0 right-0">
        <Popover open={open} onOpenChange={setOpen} align="end" trigger={<button type="button" aria-label="カレンダーを開く" disabled={props.disabled} className="flex h-control w-control items-center justify-center rounded-control text-text-muted transition-colors hover:text-text disabled:cursor-not-allowed disabled:text-text-disabled"><CalendarDays className="size-4" aria-hidden /></button>}>
          <Calendar value={props.value} mark={mark} onPick={(v) => { props.onChange(v); setOpen(false) }} />
        </Popover>
      </span>
    </span>
  )
}

export type Period = [string, string]
/** よく使う期間。週は月曜始まり */
function presets(today: string): { name: string; period: Period }[] {
  const n = toDay(today), monday = n - ((weekday(n) + 6) % 7), first = toDay(`${today.slice(0, 7)}/01`), before = toDay(`${fromDay(first - 1).slice(0, 7)}/01`)
  return [
    { name: "今日", period: [today, today] },
    { name: "昨日", period: [fromDay(n - 1), fromDay(n - 1)] },
    { name: "今週", period: [fromDay(monday), today] },
    { name: "先週", period: [fromDay(monday - 7), fromDay(monday - 1)] },
    { name: "今月", period: [fromDay(first), today] },
    { name: "先月", period: [fromDay(before), fromDay(first - 1)] },
  ]
}

/** 期間。よく使う範囲は1回、それ以外は始まりと終わりの2回押して選ぶ。順番はどちらからでもよい */
export function PeriodPicker({ label, value, onChange }: { label: string; value: Period; onChange: (v: Period) => void }) {
  const [open, setOpen] = useState(false)
  const [from, setFrom] = useState<string | null>(null)
  const [hover, setHover] = useState<string | null>(null)
  const list = presets(formatDate(new Date()))
  const same = (p: Period) => p[0] === value[0] && p[1] === value[1]
  const order = (a: string, b: string): Period => (a <= b ? [a, b] : [b, a])
  const done = (p: Period) => { onChange(p); setFrom(null); setOpen(false) }
  const range = from ? order(from, hover ?? from) : value
  return (
    <Popover
      open={open} onOpenChange={(o) => { setOpen(o); setFrom(null) }}
      trigger={<Button aria-label={`${label} ${value.join("〜")}`}><CalendarDays aria-hidden />{list.find((p) => same(p.period))?.name ?? (value[0] === value[1] ? value[0] : value.join("〜"))}</Button>}
    >
      <div className="flex">
        <div className="flex flex-col gap-px border-r border-border p-2">
          {list.map((p) => <button key={p.name} type="button" aria-pressed={same(p.period)} onClick={() => done(p.period)} className={cn("h-control whitespace-nowrap rounded-control px-3 text-left transition-colors hover:bg-hover", same(p.period) && "bg-selected hover:bg-selected")}>{p.name}</button>)}
        </div>
        <div>
          <Calendar value={range[1]} range={range} onHover={setHover} onPick={(s) => { if (from) done(order(from, s)); else { setFrom(s); setHover(s) } }} />
          <p className="flex justify-between border-t border-border px-4 py-2"><span>{range[0]}〜{range[1]}</span><span className="text-text-muted">{daysBetween(...range) + 1}日間</span></p>
        </div>
      </div>
    </Popover>
  )
}

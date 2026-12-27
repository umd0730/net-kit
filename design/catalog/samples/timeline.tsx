import { useState } from "react"
import { Timeline, useTimeView } from "@ui/chart/timeline"
import { useWidth } from "@ui/lib/hooks"
import { linear } from "@ui/lib/scale"
import { cn } from "@ui/lib/utils"

const HOUR = 3_600_000, LEFT = 160, RIGHT = 72
const start = new Date(2027, 0, 22, 6).getTime(), clock = start + 8 * HOUR
const color = { run: "bg-state-run", stop: "bg-state-stop", setup: "bg-state-setup" }
/** [状態、始まり、終わり]。時刻は6時からの時間 */
const machines: { name: string; rate: string; spans: [keyof typeof color, number, number][] }[] = [
  { name: "第1プレス", rate: "91%", spans: [["run", 0, 3.2], ["stop", 3.2, 3.9], ["run", 3.9, 8]] },
  { name: "第2プレス", rate: "78%", spans: [["setup", 0, 0.8], ["run", 0.8, 5.5], ["stop", 5.5, 6.5], ["run", 6.5, 8]] },
  { name: "脱脂洗浄機", rate: "100%", spans: [["run", 0, 8]] },
]

export default function TimelineSample() {
  const [ref, full] = useWidth<HTMLDivElement>()
  const width = Math.max(200, full - LEFT - RIGHT)
  const view = useTimeView({ clock, start, initial: 8 * HOUR, min: HOUR / 12 })
  const [cursor, setCursor] = useState<number | null>(null)
  const x = linear([view.from, view.to], [0, width])
  return (
    <div ref={ref} className="w-full">
      <Timeline view={view} home={8 * HOUR} left={LEFT} right={RIGHT} width={width} cursor={cursor} onCursor={setCursor} rightHead="稼働率">
        {machines.map((m) => (
          <div key={m.name} className="flex h-row items-center border-b border-border">
            <span style={{ width: LEFT }} className="shrink-0 px-4">{m.name}</span>
            <div style={{ width }} className="relative h-full shrink-0 overflow-hidden">
              {m.spans.map(([kind, from, to]) => {
                const left = x(start + from * HOUR)
                return <span key={from} style={{ left, width: x(start + to * HOUR) - left - 1 }} className={cn("absolute inset-y-2 rounded-mark", color[kind])} />
              })}
            </div>
            <span style={{ width: RIGHT }} className="shrink-0 pr-4 text-right">{m.rate}</span>
          </div>
        ))}
      </Timeline>
    </div>
  )
}

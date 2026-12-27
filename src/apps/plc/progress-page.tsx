import { useEffect, useRef, useState } from "react"
import { AndonScreen, andonSurface, type AndonKind } from "@ui/andon/andon"
import { RollingNumber } from "@ui/rolling-number"
import { formatInt, formatSigned } from "@ui/lib/format"
import { cn } from "@ui/lib/utils"
import { useClock } from "./data"
import { andonWord, useSignals } from "./live"

/** 計画からこの台数以上遅れたら黄にする */
const LATE = 10
const GOAL = 1600
const PLAN_SEC = 12, ACTUAL_SEC = 9 // モックでは変化が見えるように、実際の周期より速く進める

/** 生産進捗。遅れているかどうかを背景の色で、どれだけ遅れているかを1つの大きな数字で示す */
export function PlcProgressPage() {
  const clock = useClock()
  const line = useSignals().p1
  const [opened] = useState(clock)
  const sec = (clock - opened) / 1000
  const running = line.kind === "run"
  // 実績は動いていた時間だけ増える。止まっても、それまでの数は減らない
  const [ran, setRan] = useState(0), last = useRef(clock)
  useEffect(() => { const passed = clock - last.current; last.current = clock; if (running) setRan((r) => r + passed / 1000) }, [clock])
  const plan = Math.min(GOAL, 1184 + Math.floor(sec / PLAN_SEC))
  const actual = Math.min(GOAL, 1171 + Math.floor(ran / ACTUAL_SEC))
  const diff = actual - plan
  const kind: AndonKind = !running ? line.kind : diff <= -LATE ? "call" : "run"

  return (
    <AndonScreen title="生産進捗" back="plc-status">
      <div className={cn("flex h-full flex-col justify-between p-12 transition-colors", andonSurface[kind])}>
        <h1 className="text-andon-name">プレス1{!running && <span className="pl-12">{andonWord[line.kind]}</span>}</h1>
        <p className="flex items-baseline justify-center text-andon-hero"><RollingNumber>{formatSigned(diff)}</RollingNumber></p>
        <div>
          <dl className="flex justify-between">
            {([["実績", actual], ["計画", plan]] as const).map(([name, value]) => (
              <div key={name} className="flex items-baseline gap-6"><dt className="text-andon-name">{name}</dt><dd className="text-andon-number"><RollingNumber>{formatInt(value)}</RollingNumber></dd></div>
            ))}
          </dl>
          {/* 塗りが実績、縦線が現時点の計画、右端が本日の計画数 */}
          <svg viewBox="0 0 1000 40" preserveAspectRatio="none" aria-hidden className="mt-6 block h-12 w-full">
            <rect y="8" width="1000" height="24" fill="currentColor" opacity="0.24" />
            <rect y="8" width={(actual / GOAL) * 1000} height="24" fill="currentColor" />
            <rect x={(plan / GOAL) * 1000 - 3} width="6" height="40" fill="currentColor" />
          </svg>
        </div>
      </div>
    </AndonScreen>
  )
}

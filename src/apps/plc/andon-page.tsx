import { AndonScreen, AndonTile } from "@ui/andon/andon"
import { initialMachines, useClock } from "./data"
import { andonWord, isOverdue, minutesSince, useSignals } from "./live"

/** 区画の位置は工場の並びに合わせて固定する。状態が変わっても並べ替えない（位置で設備を覚えられるように） */
const layout = ["p1", "p2", "p3", "p4", "w1", "w2", "w3", "o1", "o2", "c1", "c2", "c3"]

/** 設備アンドン。どの設備に人が必要かを、離れた場所から背景の色で見分ける */
export function PlcAndonPage() {
  const clock = useClock()
  const signals = useSignals()
  return (
    <AndonScreen title="設備アンドン" back="plc-status">
      <div className="grid h-full grid-cols-4 grid-rows-3 gap-2">
        {layout.map((id) => {
          const s = signals[id]
          return (
            <AndonTile
              key={id}
              kind={s.kind}
              name={initialMachines.find((m) => m.id === id)!.short}
              word={s.handled && s.kind !== "setup" ? "対応中" : andonWord[s.kind]}
              minutes={s.kind === "run" || s.kind === "off" ? null : minutesSince(s, clock)}
              waiting={s.kind === "stop" && !s.handled}
              overdue={isOverdue(s, clock)}
            />
          )
        })}
      </div>
    </AndonScreen>
  )
}

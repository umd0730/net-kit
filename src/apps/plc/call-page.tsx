import { X } from "lucide-react"
import { useEffect, useState } from "react"
import { AndonButton, andonButton, andonSurface, type AndonKind } from "@ui/andon/andon"
import { HoldButton, IconButton } from "@ui/button"
import { useRoute } from "@ui/lib/hooks"
import { cn } from "@ui/lib/utils"
import { initialMachines, useClock } from "./data"
import { andonWord, isOverdue, minutesSince, setSignal, useSignals, type Signal } from "./live"

const calls: { kind: AndonKind; label: string; result: string }[] = [
  { kind: "stop", label: "止まった", result: "呼び出しました" },
  { kind: "call", label: "来てほしい", result: "呼び出しました" },
  { kind: "setup", label: "段取り", result: "段取りにしました" },
]

/**
 * 設備のそばに置くタブレットの画面。手袋のまま押せる大きさにする。
 * 呼び出しは1回押すだけ。運転に戻すのは周囲が見ている表示を消す操作なので、長押しにする。
 * 押した直後の1.5秒は結果だけを出し、同じ場所に次のボタンを出さない。続けて2度押しても、次の操作にならない。
 */
export function PlcCallPage() {
  const clock = useClock()
  const [, target] = useRoute()
  const machine = initialMachines.find((m) => m.id === target) ?? initialMachines[0]
  const s = useSignals()[machine.id]
  useEffect(() => { document.title = "呼び出し" }, [])
  const [sent, setSent] = useState("")
  useEffect(() => { if (!sent) return; const id = setTimeout(() => setSent(""), 1500); return () => clearTimeout(id) }, [sent])
  const act = (patch: Partial<Signal>, result: string) => { setSignal(machine.id, patch); setSent(result) }
  // 長押しが終わっても、チェックを見せる間はボタンを残す
  const [settling, setSettling] = useState(false)
  const active = settling || calls.some((c) => c.kind === s.kind)
  const back = () => { setSettling(true); setSignal(machine.id, { kind: "run", since: Date.now(), handled: false }) }

  return (
    // 設備のそばの端末。常に触れる画面なので、操作を隠す AndonScreen には載せない
    <main aria-label="呼び出し" className="@container-size flex h-dvh flex-col gap-2 overflow-hidden bg-andon-base">
      <div className={cn("relative flex min-h-0 flex-1 flex-col items-center justify-center font-bold transition-colors", andonSurface[s.kind], isOverdue(s, clock) && "animate-andon-blink")}>
        <h1 className="absolute left-6 top-6 text-touch">{machine.short}</h1>
        <p className="text-andon-number">{s.handled && s.kind !== "setup" ? "対応中" : andonWord[s.kind]}</p>
        {s.kind !== "run" && <p className="pt-6 text-touch">{minutesSince(s, clock)}分</p>}
        <span className="absolute right-4 top-4 rounded-overlay border border-border-strong bg-raised p-1 text-text">
          <IconButton label="閉じる" onClick={() => { location.hash = "plc-status" }}><X aria-hidden /></IconButton>
        </span>
      </div>
      <div className="flex shrink-0 gap-2">
        {sent ? <p role="status" className={cn(andonButton, "flex items-center justify-center bg-andon-off text-andon-light")}>{sent}</p> : active ? (
          <>
            {!settling && s.kind !== "setup" && (s.handled
              ? <AndonButton onClick={() => act({ handled: false }, "対応を取り消しました")}>対応を取り消す</AndonButton>
              : <AndonButton onClick={() => act({ handled: true }, "対応中にしました")}>対応を開始</AndonButton>
            )}
            <HoldButton onConfirm={back} onSettled={() => setSettling(false)} done="運転に戻しました" className={cn(andonButton, "bg-andon-off text-andon-light")}>長押しで運転に戻す</HoldButton>
          </>
        ) : (
          calls.map((c) => (
            <AndonButton key={c.kind} kind={c.kind} onClick={() => act({ kind: c.kind, since: Date.now(), handled: false }, c.result)}>{c.label}</AndonButton>
          ))
        )}
      </div>
    </main>
  )
}

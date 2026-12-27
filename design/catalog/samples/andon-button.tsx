import { useState } from "react"
import { AndonButton, andonButton, AndonTile } from "@ui/andon/andon"
import { HoldButton } from "@ui/button"
import { cn } from "@ui/lib/utils"

const states = { run: "運転", stop: "停止", call: "呼出" }

/** 呼び出しは1回押すだけ。取り消しは、周囲が見ている表示を消すので長押しにする */
export default function AndonButtonSample() {
  const [kind, setKind] = useState<keyof typeof states>("run")
  return (
    <div className="@container-size flex aspect-16/9 w-full flex-col gap-2 bg-andon-base font-bold">
      <div className="grid min-h-0 flex-1"><AndonTile kind={kind} name="プレス1" word={states[kind]} /></div>
      <div className="flex gap-2">
        <AndonButton kind="stop" onClick={() => setKind("stop")}>止まった</AndonButton>
        <AndonButton kind="call" onClick={() => setKind("call")}>来てほしい</AndonButton>
      </div>
      <HoldButton onConfirm={() => setKind("run")} done="運転に戻しました" className={cn(andonButton, "bg-andon-off text-andon-light")}>長押しで運転に戻す</HoldButton>
    </div>
  )
}

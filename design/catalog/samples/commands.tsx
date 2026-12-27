import { useState } from "react"
import { useActions } from "@ui/layout/commands"
import { Kbd } from "@ui/kbd"
import { useShortcut } from "@ui/lib/hooks"

export default function CommandsSample() {
  const [paused, setPaused] = useState(false)
  const toggle = () => setPaused((v) => !v)
  // 名前を付けて登録すると、Ctrl+K で探して実行できる
  useActions([{ id: "sample-pause", name: paused ? "取得を再開" : "取得を一時停止", keys: "p", run: toggle }])
  useShortcut("p", toggle)
  return (
    <p className="flex h-control items-center gap-2">
      <Kbd keys="mod+k" />または<Kbd keys="p" />
      <span className="pl-4">{paused ? "一時停止中" : "取得中"}</span>
    </p>
  )
}

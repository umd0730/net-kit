import { useState } from "react"
import { HoldButton } from "@ui/button"
import { formatInt } from "@ui/lib/format"

export default function HoldButtonSample() {
  const [count, setCount] = useState(1284)
  return (
    <div className="flex items-center gap-4">
      <HoldButton
        onConfirm={() => setCount(0)} done="0に戻しました"
        className="h-control border border-border-strong bg-surface px-3 shadow-control"
      >長押しで0に戻す</HoldButton>
      <span>{formatInt(count)} <span className="text-text-muted">回</span></span>
    </div>
  )
}

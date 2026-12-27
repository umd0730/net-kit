import { useState } from "react"
import { InlineEdit } from "@ui/inline-edit"

export default function InlineEditSample() {
  const [reason, setReason] = useState("主要顧客2社の生産調整で、11月後半の出荷が約5,200台減った。")
  const [note, setNote] = useState("")
  return (
    <div className="w-full max-w-prose">
      <InlineEdit label="差の理由" value={reason} onCommit={setReason} />
      <InlineEdit label="補足" value={note} onCommit={setNote} />
    </div>
  )
}

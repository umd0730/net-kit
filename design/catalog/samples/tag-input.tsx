import { useState } from "react"
import { TagInput } from "@ui/tag-input"
import { toHalfWidth } from "@ui/lib/input"

const clean = (s: string) => toHalfWidth(s).toUpperCase()
const isDrawing = (s: string) => /^KT-\d{4}$/.test(s)

export default function TagInputSample() {
  const [drawings, setDrawings] = useState(["KT-1101", "KT-1102", "KT1201"])
  return (
    <>
      <div className="w-dialog max-w-full"><TagInput aria-label="対象の図番" value={drawings} onChange={setDrawings} clean={clean} check={isDrawing} /></div>
      <div className="w-field-lg"><TagInput aria-label="対象の図番（操作できない状態）" value={["KT-1101", "KT-1102"]} onChange={() => {}} disabled /></div>
    </>
  )
}

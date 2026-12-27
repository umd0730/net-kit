import { useState } from "react"
import { ChoiceList } from "@ui/choice"

const cycles = [
  { value: "100", label: "0.1秒ごと", note: "1日 約860万件" },
  { value: "1000", label: "1秒ごと", note: "1日 約86万件" },
  { value: "10000", label: "10秒ごと", note: "1日 約8.6万件" },
]

export default function ChoiceListSample() {
  const [cycle, setCycle] = useState("1000")
  return (
    <>
      <div className="w-pane"><ChoiceList label="取得の間隔" value={cycle} onChange={setCycle} options={cycles} /></div>
      <div className="w-pane"><ChoiceList label="取得の間隔（権限なし）" value={cycle} onChange={setCycle} options={cycles} disabled /></div>
    </>
  )
}

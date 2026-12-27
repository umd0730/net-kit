import { useState } from "react"
import { Steps } from "@ui/steps"

const flow = [
  { name: "見積依頼", note: "2026/12/04" }, { name: "回答", note: "2026/12/11" }, { name: "発注", note: "2026/12/18" },
  { name: "納入", note: "2027/01/22" }, { name: "検収" },
]

export default function StepsSample() {
  const [current, setCurrent] = useState(3)
  return <div className="w-full"><Steps label="発注の進み具合" steps={flow} current={current} onPick={setCurrent} /></div>
}

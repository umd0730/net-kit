import { useState } from "react"
import { Stepper } from "@ui/input"

const limits = { step: 1, min: 1, max: 99 }

export default function StepperSample() {
  const [count, setCount] = useState(4)
  return (
    <>
      <div className="w-field-sm"><Stepper aria-label="数量" unit="個" value={count} onChange={setCount} limits={limits} /></div>
      <div className="w-field-sm"><Stepper aria-label="数量（操作できない状態）" unit="個" value={2} onChange={() => {}} limits={limits} disabled /></div>
    </>
  )
}

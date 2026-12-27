import { useState } from "react"
import { NumberInput } from "@ui/input"
import { Slider } from "@ui/slider"

const limits = { step: 1, min: 0, max: 999 }

export default function SliderSample() {
  const [cost, setCost] = useState(71)
  return (
    <div className="flex w-dialog max-w-full items-center gap-4">
      <span className="whitespace-nowrap">材料費</span>
      <Slider
        className="flex-1" label="材料費" text={`${cost}百万円`} value={cost} max={100} limits={limits}
        target={62} danger={cost > 68} onChange={setCost}
      />
      <span className="w-field-sm"><NumberInput aria-label="材料費の値" unit="百万円" limits={limits} strict value={cost} onChange={(v) => v !== null && setCost(v)} /></span>
    </div>
  )
}

import { useState } from "react"
import { Field } from "@ui/field"
import { NumberInput, scrub } from "@ui/input"
import { RollingNumber } from "@ui/rolling-number"
import { formatInt } from "@ui/lib/format"

const limits = { step: 10, min: 5, max: 2000 }

export default function ScrubSample() {
  const [length, setLength] = useState(400)
  return (
    <>
      <Field label="ストローク" labelProps={scrub(length, setLength, limits)} className="w-field-sm">
        {(p) => <NumberInput {...p} unit="mm" limits={limits} value={length} onChange={(v) => v !== null && setLength(v)} />}
      </Field>
      <RollingNumber className="pt-6 text-figure font-bold">{formatInt(length)}</RollingNumber>
    </>
  )
}

import { useState } from "react"
import { Field, FieldGrid } from "@ui/field"
import { DateInput, Input, NumberInput, Textarea, TimeInput } from "@ui/input"
import { Select } from "@ui/select"

const suppliers = [{ value: "T-0012", label: "東和機工" }, { value: "T-0018", label: "北斗電機" }]

export default function InputSample() {
  const [name, setName] = useState("脱脂洗浄機")
  const [length, setLength] = useState<number | null>(1200)
  const [supplier, setSupplier] = useState("T-0012")
  const [day, setDay] = useState<string | null>("2027/03/05")
  const [time, setTime] = useState<string | null>("08:30")
  const [note, setNote] = useState("納入場所は第2工場の東側搬入口です。")
  return (
    <FieldGrid columns={3} className="w-full">
      <Field label="設備名">{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      <Field label="ストローク">{(p) => <NumberInput {...p} unit="mm" value={length} onChange={setLength} />}</Field>
      <Field label="手配先">{(p) => <Select {...p} value={supplier} onChange={setSupplier} options={suppliers} />}</Field>
      <Field label="搬入日">{(p) => <DateInput {...p} value={day} onChange={setDay} />}</Field>
      <Field label="搬入時刻">{(p) => <TimeInput {...p} value={time} onChange={setTime} />}</Field>
      <Field label="連絡事項">{(p) => <Textarea {...p} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
    </FieldGrid>
  )
}

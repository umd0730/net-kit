import { useState } from "react"
import { Button } from "@ui/button"
import { DateField } from "@ui/date-field"
import { Field, FieldGrid } from "@ui/field"
import { Input, NumberInput, TimeInput } from "@ui/input"
import { Select } from "@ui/select"

const stroke = { step: 10, min: 5, max: 2000 }
const suppliers = [{ value: "T-0012", label: "東和機工" }, { value: "T-0018", label: "北斗電機" }]

export default function FieldSample() {
  const [length, setLength] = useState<number | null>(1200)
  const [due, setDue] = useState<string | null>("2027/03/05")
  const [start, setStart] = useState<string | null>("08:30")
  const [supplier, setSupplier] = useState("T-0012")
  const error = length === null ? "数値を入力" : length < stroke.min || length > stroke.max ? "5〜2,000 mm" : undefined
  return (
    <FieldGrid columns={4} className="w-full">
      <Field label="設備名">{(p) => <Input {...p} defaultValue="脱脂洗浄機" />}</Field>
      <Field label="ストローク" error={error}>{(p) => <NumberInput {...p} unit="mm" limits={stroke} value={length} onChange={setLength} />}</Field>
      <Field label="塗装前処理ラインへの搬入が終わる予定の日">{(p) => <DateField {...p} value={due} onChange={setDue} mark="2027/02/15" />}</Field>
      <Field>{() => <Button onClick={() => setLength(error ? 1200 : 2400)}>エラーを切り替え</Button>}</Field>
      <Field label="開始">{(p) => <TimeInput {...p} value={start} onChange={setStart} />}</Field>
      <Field label="依頼先">{(p) => <Select {...p} value={supplier} onChange={setSupplier} options={suppliers} />}</Field>
    </FieldGrid>
  )
}

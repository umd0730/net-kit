import { useState } from "react"
import { Button } from "@ui/button"
import { Checkbox } from "@ui/checkbox"
import { DateInput, Input, NumberInput, Textarea, TimeInput } from "@ui/input"
import { Select } from "@ui/select"
import { preview, States } from "./sample"

const pointer = [undefined, "hover", "focus-visible", "active"]
const attrs = (p?: string) => (p ? preview(p) : {})

export const ButtonStates = () => (
  <States
    columns={["default", "hover", "focus-visible", "active", "disabled", "loading"]}
    rows={(["primary", "default", "quiet", "danger"] as const).map((v) => {
      const text = v === "danger" ? "削除" : "保存"
      return [v, ...pointer.map((p) => <Button key={p} variant={v} {...attrs(p)}>{text}</Button>), <Button variant={v} disabledReason="編集した項目がありません">{text}</Button>, <Button variant={v} loading>{text}</Button>]
    })}
  />
)

const marks = [["なし", false], ["あり", true], ["一部", "indeterminate"]] as const
export const CheckboxStates = () => (
  <States
    columns={["default", "hover", "focus-visible", "active", "disabled"]}
    rows={marks.map(([name, checked]) => [name, ...[...pointer, "disabled"].map((p) => (
      <span key={p} className="flex h-control items-center"><Checkbox aria-label={name} checked={checked} disabled={p === "disabled"} {...attrs(p)} /></span>
    ))])}
  />
)

const suppliers = [["T-0012", "東和機工"], ["T-0018", "北斗電機"], ["T-0023", "三葉制御"], ["T-0031", "みなと精密工業株式会社 第二製造部"]].map(([value, label]) => ({ value, label }))
const noop = () => {}

export function InputStates() {
  const [n, setN] = useState<number | null>(1200)
  const [d, setD] = useState<string | null>("2027/03/05")
  const [t, setT] = useState<string | null>("08:30")
  const [s, setS] = useState("T-0012")
  const focus = preview("focus-visible"), bad = { "aria-invalid": true } as const
  return (
    <States
      fill columns={["default", "focus-visible", "error", "disabled", "読み取り専用、loading", "empty"]}
      rows={[
        ["文字", <Input aria-label="文字" defaultValue="脱脂洗浄機" />, <Input aria-label="文字" defaultValue="脱脂洗浄機" {...focus} />, <Input aria-label="文字" {...bad} />, <Input aria-label="文字" defaultValue="脱脂洗浄機" disabled />, <Input aria-label="文字" value="脱脂洗浄機" readOnly />, <Input aria-label="文字" />],
        ["数値", <NumberInput aria-label="数値" unit="mm" value={n} onChange={setN} />, <NumberInput aria-label="数値" unit="mm" value={n} onChange={setN} {...focus} />, <NumberInput aria-label="数値" unit="mm" value={2400} onChange={noop} {...bad} />, <NumberInput aria-label="数値" unit="mm" value={n} onChange={setN} disabled />, <NumberInput aria-label="数値" unit="mm" value={n} onChange={setN} readOnly />, <NumberInput aria-label="数値" unit="mm" value={null} onChange={noop} />],
        ["日付", <DateInput aria-label="日付" value={d} onChange={setD} />, <DateInput aria-label="日付" value={d} onChange={setD} {...focus} />, <DateInput aria-label="日付" value={null} onChange={noop} {...bad} />, <DateInput aria-label="日付" value={d} onChange={setD} disabled />, <DateInput aria-label="日付" value={d} onChange={setD} readOnly />, <DateInput aria-label="日付" value={null} onChange={noop} />],
        ["時刻", <TimeInput aria-label="時刻" value={t} onChange={setT} />, <TimeInput aria-label="時刻" value={t} onChange={setT} {...focus} />, <TimeInput aria-label="時刻" value={null} onChange={noop} {...bad} />, <TimeInput aria-label="時刻" value={t} onChange={setT} disabled />, <TimeInput aria-label="時刻" value={t} onChange={setT} readOnly />, <TimeInput aria-label="時刻" value={null} onChange={noop} />],
        ["選択", <Select aria-label="手配先" value={s} onChange={setS} options={suppliers} />, <Select aria-label="手配先" value="T-0031" onChange={setS} options={suppliers} {...focus} />, <Select aria-label="手配先" value="" onChange={noop} options={suppliers} {...bad} />, <Select aria-label="手配先" value="T-0012" onChange={setS} options={suppliers} disabled />, <Select aria-label="手配先" value="" onChange={setS} options={[]} loading />, <Select aria-label="手配先" value="" onChange={setS} options={[]} />],
        ["複数行", <Textarea aria-label="連絡事項" rows={2} defaultValue="納入場所は第2工場の東側搬入口です。" />, <Textarea aria-label="連絡事項" rows={2} {...focus} />, <Textarea aria-label="連絡事項" rows={2} {...bad} />, <Textarea aria-label="連絡事項" rows={2} disabled />, <Textarea aria-label="連絡事項" rows={2} readOnly value="納入場所は第2工場の東側搬入口です。" />, <Textarea aria-label="連絡事項" rows={2} />],
      ]}
    />
  )
}

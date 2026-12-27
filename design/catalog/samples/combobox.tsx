import { useState } from "react"
import { Combobox } from "@ui/combobox"
import { Field, FieldGrid } from "@ui/field"

const initial = [
  ["東和機工", "T-0012"], ["北斗電機", "T-0018"], ["三葉制御", "T-0023"], ["みなと精密工業株式会社 第二製造部", "T-0031"],
  ["大和鋼材", "T-0040"], ["サンライズ空圧", "T-0044"], ["中央ベアリング販売", "T-0052"], ["城南塗装", "T-0067"],
  ["ケーエス電装", "T-0071"], ["富士見ばね製作所", "T-0080"], ["旭ゴム工業", "T-0085"], ["日の出運輸", "T-0093"],
].map(([label, code]) => ({ value: code, label, note: code }))

export default function ComboboxSample() {
  const [list, setList] = useState(initial)
  const [supplier, setSupplier] = useState("T-0012")
  const add = (label: string) => {
    const value = `N-${list.length}`
    setList([...list, { value, label, note: "新規" }])
    setSupplier(value)
  }
  return (
    <FieldGrid columns={2}>
      <Field label="手配先" className="w-field-lg">{(p) => <Combobox {...p} value={supplier} onChange={setSupplier} options={list} onAdd={add} />}</Field>
      <Field label="承認者" error="承認者を選択" className="w-field-md">{(p) => <Combobox {...p} value="" onChange={() => {}} options={initial} />}</Field>
    </FieldGrid>
  )
}

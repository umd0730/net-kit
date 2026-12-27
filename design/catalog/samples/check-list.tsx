import { useState } from "react"
import { Checkbox } from "@ui/checkbox"
import { CheckList } from "@ui/choice"

const machines = [
  { value: "p1", label: "第1プレス", note: "192.168.10.21" },
  { value: "p2", label: "第2プレス", note: "192.168.10.22" },
  { value: "w1", label: "脱脂洗浄機", note: "192.168.10.31" },
  { value: "o1", label: "焼付乾燥炉 1号", note: "192.168.10.41" },
  { value: "o2", label: "焼付乾燥炉 2号", note: "停止中", disabled: true },
]

export default function CheckListSample() {
  const [ids, setIds] = useState(["p1", "p2"])
  const [checked, setChecked] = useState(true)
  return (
    <>
      <div className="w-pane"><CheckList all label="取得する設備" value={ids} onChange={setIds} options={machines} /></div>
      <label className="flex h-control items-center gap-2">
        <Checkbox checked={checked} onCheckedChange={(v) => setChecked(v === true)} />検収済み
      </label>
    </>
  )
}

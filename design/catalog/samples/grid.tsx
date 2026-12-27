import { useState } from "react"
import { Grid, type Column, type Patch } from "@ui/grid"
import { EmptyMessage } from "@ui/message"
import { formatInt } from "@ui/lib/format"
import { useHistory } from "@ui/lib/hooks"

interface Part { id: string; name: string; supplier: string; due: string | null; qty: number | null; done: boolean }
const initial: Part[] = [
  { id: "1", name: "直動ガイド", supplier: "東和機工", due: "2027/01/22", qty: 2, done: true },
  { id: "2", name: "タイミングベルト", supplier: "東和機工", due: null, qty: 12, done: false },
  { id: "3", name: "ワーク有無検出用 光電センサ（反射形・耐油ケーブル5m付き）", supplier: "三葉制御", due: "2027/02/19", qty: 0, done: false },
]
const total = (rows: Part[]) => formatInt(rows.reduce((sum, r) => sum + (r.qty ?? 0), 0))

/** type で、右揃え、選択肢、カレンダー、チェックが決まる。main は横に動かしても残る */
const columns: Column<Part>[] = [
  { key: "name", header: "品名", width: 240, main: true, editable: true, value: (r) => r.name },
  { key: "supplier", header: "手配先", width: 144, type: "select", options: ["", "東和機工", "三葉制御"], editable: true, value: (r) => r.supplier },
  { key: "due", header: "納期", width: 120, type: "date", editable: true, value: (r) => r.due },
  { key: "qty", header: "数量", unit: "個", width: 88, type: "number", editable: true, value: (r) => r.qty, total, error: (r) => (r.qty ? undefined : "1以上の数を入力してください") },
  { key: "done", header: "検収", width: 72, type: "check", editable: true, value: (r) => r.done },
]

export default function GridSample() {
  const h = useHistory(initial)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  // 入力、貼り付け、下へのコピーは、すべてここに届く
  const patch = (patches: Patch[]) => h.set((rows) => rows.map((r) => patches.filter((p) => p.row === r.id).reduce((x, p) => ({ ...x, [p.key]: p.value }), r)))
  return (
    <Grid
      id="sample-grid" label="部品" columns={columns} rows={h.value} rowKey={(r) => r.id} rowName={(r) => r.name}
      onPatch={patch} selected={selected} onSelected={setSelected}
      empty={<EmptyMessage>部品がありません</EmptyMessage>}
    />
  )
}

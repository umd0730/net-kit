import { useState } from "react"
import { Grid, type Column } from "@ui/grid"
import { EmptyMessage } from "@ui/message"

interface Delivery { id: string; name: string; supplier: string; due: string; late: number }
const deliveries: Delivery[] = [
  { id: "N-311", name: "直動ガイド", supplier: "東和機工", due: "2027/01/22", late: 0 },
  { id: "N-312", name: "サーボプレス 20kN", supplier: "北斗電機", due: "2027/01/15", late: 6 },
  { id: "N-313", name: "ロードセル", supplier: "北斗電機", due: "2027/02/05", late: 0 },
  { id: "N-314", name: "光電センサ", supplier: "三葉制御", due: "2027/02/19", late: 0 },
]
const columns: Column<Delivery>[] = [
  { key: "name", header: "品名", width: 240, main: true, value: (d) => d.name },
  { key: "supplier", header: "手配先", width: 144, value: (d) => d.supplier },
  { key: "due", header: "納期", width: 120, type: "date", value: (d) => d.due },
  // 印を付けるのは例外だけ。予定どおりの行には何も出さない
  { key: "late", header: "遅れ", width: 96, value: (d) => d.late, text: (d) => (d.late ? `${d.late}日` : ""), render: (d) => d.late > 0 && <span className="font-bold text-danger">{d.late}日</span> },
]

/** 編集できる列がないと、行のどこを押しても開く */
export default function GridListSample() {
  const [open, setOpen] = useState<string | null>(null)
  return (
    <Grid
      id="sample-list" label="納入の予定" columns={columns} rows={deliveries} rowKey={(d) => d.id} rowName={(d) => d.name}
      openKey={open} onOpen={(d) => setOpen(d.id)} empty={<EmptyMessage>納入の予定がありません</EmptyMessage>}
    />
  )
}

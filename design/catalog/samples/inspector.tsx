import { useState } from "react"
import { ChoiceList } from "@ui/choice"
import { Details } from "@ui/details"
import { Inspector } from "@ui/layout/page"

const molds = [
  { id: "M-204", name: "ドアパネル 絞り型", shots: "182,400回", next: "2027/02/03" },
  { id: "M-207", name: "ブラケット 抜き型", shots: "96,150回", next: "2027/03/18" },
  { id: "M-211", name: "カバー 曲げ型", shots: "41,020回", next: "未定" },
]

/** 横並びの領域の右端に置く。隣は一覧でも図でもよい。狭い画面では上に重なる */
export default function InspectorSample() {
  const [id, setId] = useState<string | null>(molds[0].id)
  const at = molds.findIndex((m) => m.id === id), open = molds[at]
  return (
    <div className="relative flex w-full overflow-hidden rounded-overlay border border-border">
      <div className="min-w-0 flex-1 p-4">
        <ChoiceList label="金型" value={id ?? ""} onChange={setId} options={molds.map((m) => ({ value: m.id, label: m.name }))} />
      </div>
      {open && (
        <Inspector title={open.name} onClose={() => setId(null)} onStep={(d) => setId(molds[(at + d + molds.length) % molds.length].id)}>
          <div className="p-4"><Details items={[{ name: "金型番号", value: open.id, copy: open.id }, { name: "累計ショット数", value: open.shots }, { name: "次の整備", value: open.next }]} /></div>
        </Inspector>
      )}
    </div>
  )
}

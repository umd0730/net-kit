import { useState } from "react"
import { Tabs } from "@ui/layout/page"
import { Segmented } from "@ui/segmented"

const terms: { value: "month" | "total"; label: string }[] = [{ value: "month", label: "単月" }, { value: "total", label: "累計" }]
const views: { value: "list" | "map"; label: string }[] = [{ value: "list", label: "一覧" }, { value: "map", label: "分布" }]

export default function SegmentedSample() {
  const [term, setTerm] = useState(terms[0].value)
  const [view, setView] = useState(views[0].value)
  return (
    <>
      <Segmented label="集計" value={term} onChange={setTerm} options={terms} />
      <Segmented label="集計（操作できない状態）" value="month" onChange={() => {}} options={terms} disabled />
      <Tabs label="表示" value={view} onChange={setView} options={views} />
    </>
  )
}

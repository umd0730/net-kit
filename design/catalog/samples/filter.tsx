import { useState } from "react"
import { CountLink, FilterBar, useFilter, type FilterDef } from "@ui/filter"
import { SearchInput } from "@ui/input"
import { matches } from "@ui/lib/input"

interface Tool { name: string; place: string; state: string }
const tools: Tool[] = [
  { name: "トルクレンチ 100N・m", place: "第1工場", state: "校正期限切れ" },
  { name: "デジタルノギス 150mm", place: "第1工場", state: "使用中" },
  { name: "絶縁抵抗計", place: "第2工場", state: "保管中" },
  { name: "ハイトゲージ 300mm", place: "第2工場", state: "校正期限切れ" },
]
const defs: FilterDef<Tool>[] = [
  { key: "place", name: "場所", value: (t) => t.place },
  { key: "state", name: "状態", value: (t) => t.state },
]

/** 絞り込みは表に限らない。図でも、shown だけを描けば同じように使える */
export default function FilterSample() {
  const [query, setQuery] = useState("")
  const { filters, setFilters, shown } = useFilter("sample-tools", defs, tools)
  const expired = tools.filter((t) => t.state === "校正期限切れ").length
  return (
    <div className="flex w-full flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput label="計測器を検索" value={query} onChange={setQuery} className="w-field-md" />
        <FilterBar defs={defs} rows={tools} filters={filters} onChange={setFilters} />
        <CountLink tone="danger" onClick={() => setFilters({ state: ["校正期限切れ"] })} className="ml-auto">校正期限切れ {expired}件</CountLink>
      </div>
      <p>{shown.filter((t) => matches(query, t.name, t.place)).map((t) => t.name).join("、") || "条件に合う計測器がありません"}</p>
    </div>
  )
}

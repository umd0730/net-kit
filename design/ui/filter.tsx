import { ListFilter, X } from "lucide-react"
import { useMemo, useState, type ComponentProps } from "react"
import { usePersistentState, useShortcut } from "@ui/lib/hooks"
import { isComposing, toHalfWidth } from "@ui/lib/input"
import { cn } from "@ui/lib/utils"
import { Button } from "./button"
import { CheckMark } from "./checkbox"
import { Popover } from "./popover"

export interface FilterDef<T> { key: string; name: string; value: (r: T) => string; /** 並び順を決めたいとき */ order?: string[] }
type Filters = Record<string, string[]>

/** 絞り込み。同じ項目の中は「どれか」、項目どうしは「すべて」。端末に記憶する */
export function useFilter<T>(id: string, defs: FilterDef<T>[], rows: T[]) {
  const [filters, setFilters] = usePersistentState<Filters>(`filter:${id}`, {})
  const shown = useMemo(() => rows.filter((r) => defs.every((d) => !filters[d.key]?.length || filters[d.key].includes(d.value(r)))), [rows, defs, filters])
  return { filters, setFilters, shown, active: defs.some((d) => filters[d.key]?.length) }
}

/** 選んだ条件を札にして並べる。札を押すと直せる。F で開き、文字を打つと項目名と値の両方から探す */
export function FilterBar<T>({ defs, rows, filters, onChange }: { defs: FilterDef<T>[]; rows: T[]; filters: Filters; onChange: (f: Filters) => void }) {
  const [open, setOpen] = useState<string | null>(null)
  useShortcut("f", () => setOpen("all"))
  const chips = defs.filter((d) => filters[d.key]?.length)
  const toggle = (key: string, value: string) => {
    const now = filters[key] ?? []
    onChange({ ...filters, [key]: now.includes(value) ? now.filter((v) => v !== value) : [...now, value] })
  }
  const list = (only?: FilterDef<T>) => <Choices defs={only ? [only] : defs} all={defs} rows={rows} filters={filters} onToggle={toggle} />
  return (
    <div className="flex flex-wrap items-center gap-2">
      {chips.map((d) => (
        <span key={d.key} className="flex h-control items-center rounded-control border border-border-strong bg-surface shadow-control">
          <Popover open={open === d.key} onOpenChange={(o) => setOpen(o ? d.key : null)} trigger={
            <button type="button" className="flex h-full items-center gap-2 whitespace-nowrap rounded-control pl-2 pr-1 transition-colors hover:bg-hover">
              <span className="text-text-muted">{d.name}</span>{filters[d.key].length > 2 ? `${filters[d.key].length}件` : filters[d.key].join("、")}
            </button>
          }>{list(d)}</Popover>
          <button type="button" aria-label={`${d.name}の条件を削除`} onClick={() => onChange({ ...filters, [d.key]: [] })} className="flex h-full w-6 items-center justify-center rounded-control text-text-muted transition-colors hover:bg-hover hover:text-text"><X className="size-3" aria-hidden /></button>
        </span>
      ))}
      <Popover open={open === "all"} onOpenChange={(o) => setOpen(o ? "all" : null)} trigger={<Button variant="quiet" className="min-w-0 px-2 text-text-muted"><ListFilter aria-hidden />絞り込み</Button>}>{list()}</Popover>
    </div>
  )
}

/** 対応が必要なものの件数。押すと、その対象だけに絞る。絞り込みの帯の右端か、表の下に置く */
export const CountLink = ({ tone, className, ...props }: ComponentProps<"button"> & { tone: "danger" | "warning" }) => (
  <button type="button" {...props} className={cn("press flex h-control items-center whitespace-nowrap rounded-control px-2 underline hover:bg-hover", tone === "danger" ? "text-danger" : "text-warning", className)} />
)

function Choices<T>({ defs, all, rows, filters, onToggle }: { defs: FilterDef<T>[]; all: FilterDef<T>[]; rows: T[]; filters: Filters; onToggle: (key: string, value: string) => void }) {
  const [query, setQuery] = useState("")
  const [index, setIndex] = useState(0)
  const q = toHalfWidth(query).toLowerCase()
  const entries = defs.flatMap((d) => {
    // 件数は、ほかの項目の条件をかけた後の数。押す前に結果の量がわかる
    const pool = rows.filter((r) => all.every((o) => o.key === d.key || !filters[o.key]?.length || filters[o.key].includes(o.value(r))))
    const values = [...new Set(rows.map(d.value))].sort((a, b) => (d.order ? d.order.indexOf(a) - d.order.indexOf(b) : a.localeCompare(b, "ja", { numeric: true })))
    return values.map((v) => ({ def: d, value: v, count: pool.filter((r) => d.value(r) === v).length }))
  }).filter((e) => toHalfWidth(`${e.def.name} ${e.value}`).toLowerCase().includes(q))
  return (
    <div className="flex max-h-palette min-w-menu flex-col">
      <input
        role="combobox" aria-expanded aria-controls="filter-list" aria-activedescendant={`filter-${index}`} aria-label="条件を検索" autoComplete="off"
        value={query} onChange={(e) => { setQuery(e.target.value); setIndex(0) }}
        onKeyDown={(e) => {
          if (isComposing(e) || !entries.length) return
          const d = { ArrowDown: 1, ArrowUp: -1 }[e.key]
          if (d) { e.preventDefault(); const n = (index + d + entries.length) % entries.length; setIndex(n); document.getElementById(`filter-${n}`)?.scrollIntoView({ block: "nearest" }) }
          if (e.key === "Enter") { e.preventDefault(); onToggle(entries[index].def.key, entries[index].value) }
        }}
        className="h-row shrink-0 border-b border-border bg-transparent px-3 outline-none"
      />
      <ul id="filter-list" role="listbox" aria-label="条件" aria-multiselectable className="min-h-0 overflow-y-auto p-1">
        {entries.map((e, i) => (
          <li key={e.def.key + e.value} role="presentation">
            {defs.length > 1 && entries[i - 1]?.def !== e.def && <span className="flex px-2 pb-1 pt-2 text-text-muted">{e.def.name}</span>}
            <div id={`filter-${i}`} role="option" aria-selected={!!filters[e.def.key]?.includes(e.value)} onPointerMove={() => setIndex(i)} onClick={() => onToggle(e.def.key, e.value)} className={cn("flex h-control items-center gap-2 whitespace-nowrap rounded-control px-2", i === index && "bg-hover")}>
              <CheckMark checked={!!filters[e.def.key]?.includes(e.value)} />
              {e.value}<span className="ml-auto pl-6 text-text-muted">{e.count}</span>
            </div>
          </li>
        ))}
        {entries.length === 0 && <li className="px-2 py-1 text-text-muted">一致する条件がありません</li>}
      </ul>
    </div>
  )
}

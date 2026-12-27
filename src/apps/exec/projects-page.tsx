import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ProjectMap } from "./project-map"
import { useActions } from "@ui/layout/commands"
import { Inspector, Page, Section, Tabs } from "@ui/layout/page"
import { ActivityList } from "@ui/activity"
import { Button } from "@ui/button"
import { FilterBar, useFilter, type FilterDef } from "@ui/filter"
import { Grid, type Column, type Patch } from "@ui/grid"
import { HistoryButtons } from "@ui/history"
import { NumberInput, SearchInput } from "@ui/input"
import { EmptyMessage } from "@ui/message"
import { RollingNumber } from "@ui/rolling-number"
import { Slider } from "@ui/slider"
import { formatDate, formatFixed, formatInt, formatSigned } from "@ui/lib/format"
import { useHistory, usePersistentState, useRoute } from "@ui/lib/hooks"
import { matches } from "@ui/lib/input"
import { linear, ticks } from "@ui/lib/scale"
import { cn } from "@ui/lib/utils"
import { ALERT, gap, margin, projects as initial, sum, type Project } from "./data"
import { FLOOR, percent, signed } from "./rate"

const owners = [...new Set(initial.map((p) => p.owner))]
/** 差の棒の目盛り。10pt刻み。読み込んだ時の値が収まる幅を下限にし、収まらない間だけ、−100ptまで広げる。1件を動かしても、ほかの行の棒は変わらない */
const scaleOf = (l: Project[]) => { const gaps = l.map(gap); return [Math.max(FLOOR, Math.min(0, Math.floor(Math.min(...gaps) / 10) * 10)), Math.max(0, Math.ceil(Math.max(...gaps) / 10) * 10)] }

export function ProjectsPage() {
  const h = useHistory<Project[]>(initial, { keep: "projects" })
  const projects = h.value
  const [low, high] = scaleOf([...initial, ...projects])
  const [tab, setTab] = usePersistentState<"list" | "map">("projects-tab", "list")
  const [query, setQuery] = useState("")
  const [, target] = useRoute()
  const [openKey, setOpenKey] = useState<string | null>(target)
  // 開いている案件は、直して条件から外れても、次へ移るか条件を変えるまで残す
  const [kept, setKept] = useState<string | null>(null)
  const setOpen = (id: string | null) => { setOpenKey(id); setKept(id) }
  const defs = useMemo<FilterDef<Project>[]>(() => [
    { key: "gap", name: "粗利率", value: (p) => (gap(p) <= ALERT ? "5pt以上低下" : gap(p) < 0 ? "低下" : "計画以上"), order: ["5pt以上低下", "低下", "計画以上"] },
    { key: "owner", name: "担当", value: (p) => p.owner },
    { key: "customer", name: "顧客", value: (p) => p.customer },
    { key: "month", name: "納期", value: (p) => p.due.slice(0, 7) },
  ], [])
  const { filters, setFilters, shown: filtered } = useFilter("projects", defs, projects)
  const shown = useMemo(() => { const hit = new Set(filtered); return projects.filter((p) => p.id === kept || (hit.has(p) && matches(query, p.id, p.name, p.customer, p.owner))) }, [projects, filtered, query, kept])
  const search = (q: string) => { setKept(null); setQuery(q) }, narrow = (f: typeof filters) => { setKept(null); setFilters(f) }
  const reset = () => { search(""); narrow({}) }
  useEffect(() => { if (target) { reset(); setOpen(target) } }, [target])

  const change = useCallback((id: string, f: (p: Project) => Project, tag?: string) => h.set((l) => l.map((p) => (p.id === id ? f(p) : p)), tag), [h.set])
  const patch = useCallback((ps: Patch[]) => h.set((l) => l.map((p) => ({ ...p, ...Object.fromEntries(ps.filter((x) => x.row === p.id && x.value !== null).map((x) => [x.key, x.value])) }))), [h.set])
  const columns = useMemo<Column<Project>[]>(() => [
    { key: "name", header: "案件", width: 288, main: true, value: (p) => p.name },
    { key: "id", header: "案件番号", width: 80, value: (p) => p.id },
    { key: "gap", header: "粗利率の差", unit: "pt", width: 160, type: "number", value: gap, text: (p) => signed(gap(p)), render: (p) => <Gap value={gap(p)} low={low} high={high} /> },
    { key: "forecast", header: "見込み", unit: "%", width: 88, type: "number", value: (p) => margin(p, "forecast"), text: (p) => percent(margin(p, "forecast")), total: (l) => percent(rate(l, "forecast")) },
    { key: "plan", header: "計画", unit: "%", width: 72, type: "number", value: (p) => margin(p, "plan"), text: (p) => formatFixed(margin(p, "plan"), 1), total: (l) => formatFixed(rate(l, "plan"), 1) },
    { key: "amount", header: "受注額", unit: "百万円", width: 112, type: "number", value: (p) => p.amount, total: (l) => formatInt(l.reduce((s, p) => s + p.amount, 0)) },
    { key: "due", header: "納期", width: 104, type: "date", editable: true, value: (p) => p.due },
    { key: "owner", header: "担当", width: 88, type: "select", options: owners, editable: true, value: (p) => p.owner },
    { key: "customer", header: "顧客", width: 200, value: (p) => p.customer },
  ], [low, high])
  const open = projects.find((p) => p.id === openKey)
  // 「次へ」「前へ」は、見えている順に進める。一覧は並べ替えた後の順、分布は左からの納期の順
  const order = useRef<string[]>([])
  const onOrder = useCallback((keys: string[]) => { order.current = keys }, [])
  const step = (d: 1 | -1) => {
    const keys = tab === "list" ? order.current : [...shown].sort((a, b) => a.due.localeCompare(b.due)).map((p) => p.id)
    const next = keys[Math.max(0, Math.min(keys.length - 1, keys.indexOf(openKey ?? "") + d))]
    if (next) setOpen(next)
  }
  useActions([
    { id: "projects-list", name: "一覧で見る", run: () => setTab("list") },
    { id: "projects-map", name: "納期と粗利率の分布で見る", run: () => setTab("map") },
    { id: "projects-low", name: "粗利率が5pt以上低下した案件だけ表示", run: () => narrow({ gap: ["5pt以上低下"] }) },
  ])
  const empty = <EmptyMessage action={<Button onClick={reset}>絞り込みを解除</Button>}>条件に合う案件がありません</EmptyMessage>
  return (
    <Page
      title="案件別採算"
      tabs={<Tabs label="表示" value={tab} onChange={setTab} options={[{ value: "list", label: "一覧" }, { value: "map", label: "分布" }]} />}
      actions={<HistoryButtons history={h} />}
      tools={
        <>
          <SearchInput label="案件番号、案件、顧客、担当で検索" value={query} onChange={search} className="w-field-md" />
          <FilterBar defs={defs} rows={projects} filters={filters} onChange={narrow} />
        </>
      }
    >
      <div className="flex min-w-0 flex-1 flex-col">
        {!shown.length ? empty : tab === "list" ? (
          <Grid
            id="projects" label="案件別採算" columns={columns} rows={shown} rowKey={(p) => p.id} rowName={(p) => p.name} onPatch={patch} openKey={openKey} onOpen={(p) => setOpen(p.id)} onOrder={onOrder}
            footer={`${shown.length}件`} empty={empty}
          />
        ) : <ProjectMap projects={shown} all={[...initial, ...projects]} open={openKey} onOpen={setOpen} />}
      </div>
      {open && (
        <Inspector title={open.name} onClose={() => setOpen(null)} onStep={step}>
          <Detail key={open.id} p={open} change={(f, tag) => change(open.id, f, tag)} seal={h.seal} />
        </Inspector>
      )}
    </Page>
  )
}

/** 合計の受注額と原価から求める。案件ごとの率の平均ではない */
const rate = (l: Project[], k: "plan" | "forecast") => { const a = l.reduce((s, p) => s + p.amount, 0); return a ? ((a - l.reduce((s, p) => s + sum(p, k), 0)) / a) * 100 : 0 }

/** 差の棒。全案件が収まる1つの目盛りを使い、長さをそのまま比べられるようにする */
function Gap({ value, low, high }: { value: number; low: number; high: number }) {
  const bad = value <= ALERT, x = linear([low, high], [0, 72]), end = x(Math.max(low, value))
  return (
    <>
      <svg width="72" height="16" aria-hidden className="morph mr-auto shrink-0"><line x1={x(0)} x2={x(0)} y1="0" y2="16" className="stroke-border-control" /><rect x={Math.min(x(0), end)} width={Math.abs(end - x(0))} y="4" height="8" className={bad ? "fill-danger" : "fill-border-control"} /></svg>
      <span className={cn(bad && "font-bold text-danger")}>{signed(value)}</span>
    </>
  )
}

/** 2割の余裕を持たせた、切りのよい最大値 */
const roomFor = (v: number) => ticks(0, v * 1.2, 4).values.at(-1)!

/** 原価の見込みを動かすと、粗利率がその場で変わる。一覧と分布にも同時に反映する */
function Detail({ p, change, seal }: { p: Project; change: (f: (p: Project) => Project, tag?: string) => void; seal: () => void }) {
  const [held, setHeld] = useState<number | null>(null)
  // つまみの目盛り。読み込んだ時の原価が収まる幅を下限にし、収まらない値を打ったときだけ広げる。引いている間は変えない
  const largest = (q: Project) => Math.max(...q.costs.flatMap((c) => [c.plan, c.forecast]))
  const base = roomFor(largest(initial.find((q) => q.id === p.id) ?? p)), max = held ?? (largest(p) <= base ? base : roomFor(largest(p)))
  const limits = { step: 1, min: 0, max: 9999 }
  const setCost = (i: number, v: number) => change((q) => ({ ...q, costs: q.costs.map((c, j) => (j === i ? { ...c, forecast: v } : c)) }), `cost-${i}`)
  const low = gap(p) <= ALERT
  return (
    <div className="flex flex-col gap-8 p-4 pb-8">
      <div>
        <dl className="flex items-end justify-between gap-4">
          <div><dt className="text-text-muted">粗利率の見込み</dt><dd className={cn("flex items-baseline text-figure font-bold", low && "text-danger")}><RollingNumber>{percent(margin(p, "forecast"))}</RollingNumber><span className="text-heading">%</span></dd></div>
          <div className="text-right"><dt className="text-text-muted">計画 {formatFixed(margin(p, "plan"), 1)}%</dt><dd className={cn(low && "font-bold text-danger")}>{signed(gap(p))}pt</dd></div>
          <div className="text-right"><dt className="text-text-muted">受注額</dt><dd>{formatInt(p.amount)}百万円</dd></div>
        </dl>
      </div>
      <Section title="原価の見込み" actions={<span className="text-text-muted">百万円</span>}>
        <div>
          {p.costs.map((c, i) => {
            const over = c.forecast > c.plan * 1.1
            return (
              <div key={c.name} className="border-t border-border py-2">
                <div className="flex items-center justify-between gap-2">
                  <span>{c.name}</span>
                  <span className="flex items-center gap-2"><span className={cn("whitespace-nowrap", over ? "font-bold text-danger" : "text-text-muted")}>{c.forecast !== c.plan && formatSigned(c.forecast - c.plan)}</span><span style={{ width: 72 }}><NumberInput aria-label={`${c.name}の見込み`} limits={limits} strict value={c.forecast} onChange={(v) => v !== null && setCost(i, v)} onBlur={seal} /></span></span>
                </div>
                <Slider className="mt-1" label={`${c.name}の見込み`} text={`${c.forecast}百万円`} value={c.forecast} target={c.plan} max={max} limits={limits} danger={over} onChange={(v) => setCost(i, v)} onStart={() => setHeld(max)} onEnd={() => { setHeld(null); seal() }} />
              </div>
            )
          })}
          <div className="flex justify-between border-t border-border-strong py-2 font-bold"><span>合計</span><span>{formatInt(sum(p, "forecast"))}<span className="pl-3 font-normal text-text-muted">計画 {formatInt(sum(p, "plan"))}</span></span></div>
        </div>
      </Section>
      <Section title="経緯">
        <ActivityList keep={`project-${p.id}`} label="経緯" items={p.comments} onAdd={(text) => change((q) => ({ ...q, comments: [{ date: formatDate(new Date()), author: "自分", text }, ...q.comments] }))} />
      </Section>
    </div>
  )
}

import { useMemo, useState } from "react"
import { RangeChart, type Range } from "@ui/chart/range-chart"
import { useActions } from "@ui/layout/commands"
import { Page } from "@ui/layout/page"
import { HistoryButtons } from "@ui/history"
import { InlineEdit } from "@ui/inline-edit"
import { Segmented } from "@ui/segmented"
import { formatFixed, formatInt, formatSigned } from "@ui/lib/format"
import { useHistory, usePersistentState, useWidth } from "@ui/lib/hooks"
import { linear } from "@ui/lib/scale"
import { cn } from "@ui/lib/utils"
import { aggregate, byDivision, LATEST, metrics, months, total, type Metric, type Triple } from "./data"

/** 達成率がこの値を下回ったときだけ色を付ける */
const ALERT = 95
type Against = "budget" | "previous"
const bad = (v: Triple, a: Against) => v.actual !== null && (v.actual / v[a]) * 100 < ALERT

type Reasons = Record<string, string>
const initial: Reasons = Object.fromEntries(byDivision.flatMap((d) => Object.entries(d.reasons).map(([m, text]) => [`${d.name}-${m}`, text!])))

export function ResultsPage() {
  const [metric, setMetric] = usePersistentState<Metric>("results-metric", "profit")
  const [against, setAgainst] = usePersistentState<Against>("results-against", "budget")
  const [range, setRange] = useState<Range>([LATEST, LATEST])
  const [hover, setHover] = useState<number | null>(null)
  const [division, setDivision] = useState<string | null>(null)
  const reasons = useHistory<Reasons>(initial, { keep: "reasons" })

  const targetName = against === "budget" ? "予算" : "前年"
  const metricName = metrics.find((m) => m.key === metric)!.name
  const source = division ? byDivision.find((d) => d.name === division)!.values : total
  const shown: Range = hover === null ? range : [hover, hover]
  const period = months[shown[0]].value + (shown[1] > shown[0] ? `〜${months[shown[1]].value}` : "")
  const data = useMemo(() => months.map((m, i) => ({ label: m.label, actual: source[metric][i].actual, target: source[metric][i][against] })), [source, metric, against])

  useActions([
    ...metrics.map((m) => ({ id: `metric-${m.key}`, name: `${m.name}を表示`, run: () => setMetric(m.key) })),
    { id: "results-sum", name: "4月からの累計にする", run: () => setRange([0, LATEST]) },
    { id: "results-prev", name: against === "budget" ? "前年と比べる" : "予算と比べる", run: () => setAgainst(against === "budget" ? "previous" : "budget") },
  ])
  const quick = range[0] === LATEST && range[1] === LATEST ? "month" : range[0] === 0 && range[1] === LATEST ? "sum" : ""
  return (
    <Page
      title="業績"
      actions={
        <>
          <HistoryButtons history={reasons} />
          <Segmented label="期間" value={quick} onChange={(v) => setRange(v === "sum" ? [0, LATEST] : [LATEST, LATEST])} options={[{ value: "month", label: "最新月" }, { value: "sum", label: "累計" }]} />
          <Segmented label="比較対象" value={against} onChange={setAgainst} options={[{ value: "budget", label: "予算比" }, { value: "previous", label: "前年比" }]} />
        </>
      }
    >
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="flex items-baseline justify-between gap-4 px-6 pt-4">
          <p className="text-heading font-bold">{period}<span className="pl-4">{division ?? "全社"}</span></p>
          <span className="text-text-muted">百万円</span>
        </div>
        {/* 指標の数値そのものを押して、下のグラフを切り替える。数値の一覧と Tabs を1つにする */}
        <div role="tablist" aria-label="指標" className="grid grid-cols-4 border-b border-border px-3 pt-2">
          {metrics.map(({ key, name }) => {
            const v = aggregate(source[key], shown), on = key === metric, low = bad(v, against)
            return (
              <button
                key={key} type="button" role="tab" aria-selected={on} tabIndex={on ? 0 : -1} onClick={() => setMetric(key)}
                onKeyDown={(e) => {
                  const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
                  if (!d) return
                  e.preventDefault()
                  const i = (metrics.findIndex((m) => m.key === key) + d + metrics.length) % metrics.length
                  setMetric(metrics[i].key);
                  (e.currentTarget.parentElement!.children[i] as HTMLElement).focus()
                }}
                className={cn("focus-inset min-w-0 rounded-t-control border-b-2 px-3 pb-3 pt-2 text-left transition-colors", on ? "border-brand" : "border-transparent hover:bg-hover")}>
                <span className={cn("block", !on && "text-text-muted")}>{name}</span>
                <span className="block text-figure font-bold">{v.actual === null ? "−" : formatInt(v.actual)}</span>
                <span className="flex flex-wrap gap-x-3 whitespace-nowrap">
                  <span className="text-text-muted">{targetName} {formatInt(v[against])}</span>
                  {v.actual !== null && <span className={cn(low && "font-bold text-danger")}>{formatSigned(v.actual - v[against])}　{formatFixed((v.actual / v[against]) * 100, 1)}%</span>}
                </span>
              </button>
            )
          })}
        </div>
        <div className="px-6 pt-4"><RangeChart label={`${metricName}の月別推移と期間の選択`} targetName={targetName} data={data} range={range} onRange={setRange} onHover={setHover} /></div>
        <Divisions metric={metric} against={against} targetName={targetName} range={shown} month={range[1]} selected={division} onSelect={setDivision} reasons={reasons.value} onReason={(name, month, text) => reasons.set((r) => ({ ...r, [`${name}-${month}`]: text }))} />
      </div>
    </Page>
  )
}

/**
 * 予算から実績までの差を、部門ごとの増減に分けて1段ずつ積む。
 * どの部門が全社の差を作ったかを、棒の長さと位置で読む。
 */
function Divisions({ metric, against, targetName, range, month, selected, onSelect, reasons, onReason }: { metric: Metric; against: Against; targetName: string; range: Range; /** 状況を書く月。グラフに重ねている間は変えない */ month: number; selected: string | null; onSelect: (n: string | null) => void; reasons: Reasons; onReason: (name: string, month: number, text: string) => void }) {
  const [ref, width] = useWidth<HTMLTableCellElement>()
  const rows = byDivision.map((d) => ({ name: d.name, v: aggregate(d.values[metric], range) })).map((r) => ({ ...r, diff: r.v.actual === null ? null : r.v.actual - r.v[against] }))
  const all = aggregate(total[metric], range)
  let run = 0
  const steps = rows.map((r) => { const from = run; run += r.diff ?? 0; return [from, run] as const })
  const edges = [0, run, ...steps.flat()], w = Math.max(80, width - 16)
  const x = linear([Math.min(...edges), Math.max(...edges)], [24, w - 24])
  const cell = "h-row border-b border-border px-2 align-top py-2"
  const head = "h-row whitespace-nowrap border-b border-border-strong px-2 font-normal text-text-muted"
  return (
    <div className="px-6 pb-6 pt-6">
      {/* 部門別の差を、表と図で同じ行に並べる。棒が行をまたいでつながるので Grid には載せない */}
      <table className="w-full table-fixed border-separate border-spacing-0" aria-label="部門別の差">
        <colgroup>{[176, 72, 72, 72, "26%", undefined].map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>
        <thead>
          <tr>
            <th scope="col" className={cn(head, "text-left")}>部門</th><th scope="col" className={cn(head, "text-right")}>{targetName}</th><th scope="col" className={cn(head, "text-right")}>実績</th><th scope="col" className={cn(head, "text-right")}>差</th>
            <th scope="col" ref={ref} className={cn(head, "text-left")}>
              {/* 左の縦線が予算、右へ伸びると増、左へ伸びると減 */}
              <span className="relative block h-row">
                <span style={{ left: x(0) }} className={cn("absolute bottom-0 flex h-row -translate-x-1/2 items-center", Math.abs(x(0) - x(run)) < 40 && "invisible")}>{targetName}</span>
                <span style={{ left: x(run) }} className="absolute bottom-0 flex h-row -translate-x-1/2 items-center font-bold text-text">実績</span>
              </span>
            </th>
            <th scope="col" className={cn(head, "pl-4 text-left")}>{months[month].label}の状況</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const low = bad(r.v, against), [a, b] = steps[i], on = selected === r.name
            return (
              <tr key={r.name} onClick={(e) => { if (!(e.target as Element).closest("button, textarea")) onSelect(on ? null : r.name) }} className={cn("cursor-pointer transition-colors", on ? "bg-selected" : "hover:bg-hover")}>
                <th scope="row" className={cn(cell, "p-0 text-left font-normal")}><button /* ui-original: 行の見出しを押すと、画面全体がその部門に絞られる */ type="button" aria-pressed={on} onClick={() => onSelect(on ? null : r.name)} className="focus-inset w-full px-2 py-2 text-left">{r.name}</button></th>
                <td className={cn(cell, "text-right text-text-muted")}>{formatInt(r.v[against])}</td>
                <td className={cn(cell, "text-right")}>{r.v.actual === null ? "−" : formatInt(r.v.actual)}</td>
                <td className={cn(cell, "text-right", low && "font-bold text-danger")}>{r.diff === null ? "−" : formatSigned(r.diff)}</td>
                <td className={cn(cell, "py-0")}>
                  <svg width={w} height="40" aria-hidden className="morph block">
                    <line x1={x(0)} x2={x(0)} y1="0" y2="40" strokeDasharray="2 3" className="stroke-border-control" />
                    <line x1={x(run)} x2={x(run)} y1="0" y2="40" className="stroke-text" />
                    {r.diff !== null && <rect x={Math.min(x(a), x(b))} width={Math.max(2, Math.abs(x(b) - x(a)))} y="12" height="16" className={low ? "fill-danger" : "fill-border-control"} />}
                    {i < rows.length - 1 && <line x1={x(b)} x2={x(b)} y1="28" y2="40" className="stroke-border-control" />}
                    {i > 0 && <line x1={x(a)} x2={x(a)} y1="0" y2="12" className="stroke-border-control" />}
                  </svg>
                </td>
                <td className={cn(cell, "py-1")}><InlineEdit label={`${r.name}の${months[month].label}の状況`} value={reasons[`${r.name}-${month}`] ?? ""} onCommit={(t) => onReason(r.name, month, t)} /></td>
              </tr>
            )
          })}
          <tr className="font-bold">
            <th scope="row" className="px-2 py-2 text-left">全社</th>
            <td className="px-2 py-2 text-right">{formatInt(all[against])}</td><td className="px-2 py-2 text-right">{all.actual === null ? "−" : formatInt(all.actual)}</td>
            <td className={cn("px-2 py-2 text-right", bad(all, against) && "text-danger")}>{all.actual === null ? "−" : formatSigned(all.actual - all[against])}</td><td /><td />
          </tr>
        </tbody>
      </table>
    </div>
  )
}

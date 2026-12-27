import { ArrowUpRight, ChevronDown } from "lucide-react"
import { createElement, useState, type ReactNode } from "react"
import { Page } from "@ui/layout/page"
import { Button } from "@ui/button"
import { cn } from "@ui/lib/utils"
import type { SampleInfo } from "./samples"
import { Code, demoOf } from "./code"

export const preview = (p: string) => ({ "data-preview": p }) as object

/** 部品見本の1ページ。states には、見本の下に添える状態の一覧を渡す */
export function SamplePage({ title, items, states = {} }: { title: string; items: SampleInfo[]; states?: Record<string, ReactNode> }) {
  return (
    <Page title={title}>
      <div className="min-w-0 flex-1 overflow-y-auto px-6 pb-12">
        {items.map((s) => <Sample key={s.file} {...s} states={states[s.file]} />)}
      </div>
    </Page>
  )
}

/** 部品1つ。左に名前と使う場面、右に動く見本。コードは見本のすぐ下に開く */
function Sample({ file, name, use, wide, open, states }: SampleInfo & { states?: ReactNode }) {
  const [code, setCode] = useState(false)
  return (
    <section aria-label={name} className="border-b border-border py-6 last:border-b-0">
      <div className="grid grid-cols-12 gap-x-6 gap-y-4">
        <div className={cn("col-span-12 flex flex-col items-start gap-2", wide ? "md:flex-row md:items-center md:gap-4" : "md:col-span-3")}>
          <div className={cn(wide && "md:flex md:flex-1 md:items-baseline md:gap-4")}>
            <h2 className="font-bold">{name}</h2>
            <p className="text-pretty text-text-muted">{use}</p>
          </div>
          <Button variant="quiet" className={cn("min-w-0 px-2", !wide && "-ml-2")} aria-expanded={code} onClick={() => setCode(!code)}>
            <ChevronDown aria-hidden className={cn("transition-transform", code && "rotate-180")} />コード
          </Button>
        </div>
        <div className={cn("col-span-12 flex min-w-0 flex-wrap items-start gap-x-8 gap-y-4", !wide && "md:col-span-9")}>
          {open ? <Button onClick={() => { location.hash = open }}>画面を開く<ArrowUpRight aria-hidden /></Button> : createElement(demoOf(file))}
        </div>
      </div>
      {code && <Code file={file} className="mt-4 max-h-code rounded-overlay border border-border" />}
      {states && <div className="pt-6">{states}</div>}
    </section>
  )
}

/** 行に部品、列に状態を並べる。どの列でも部品の上端がそろう */
export function States({ columns, rows, fill }: { columns: string[]; rows: [string, ...ReactNode[]][]; /** 入力欄のように幅を持たない部品。列を等分する */ fill?: boolean }) {
  return (
    <div className="overflow-x-auto">
      {/* 部品の状態を並べる表。セルの中身が部品そのもので、値を比べる Grid とは役割が違う */}
      <table style={fill ? { minWidth: 960 } : undefined} className={cn("border-separate border-spacing-0", fill && "w-full table-fixed")}>
        <thead><tr><td style={fill ? { width: 72 } : undefined} className="border-b border-border-strong" />{columns.map((c) => <th key={c} scope="col" className="h-row whitespace-nowrap border-b border-border-strong px-3 text-left font-normal text-text-muted">{c}</th>)}</tr></thead>
        <tbody>
          {rows.map(([name, ...cells]) => (
            <tr key={name}>
              <th scope="row" className="whitespace-nowrap border-b border-border py-3 pr-6 text-left align-top font-normal"><span className="flex h-control items-center">{name}</span></th>
              {cells.map((c, i) => <td key={i} className="border-b border-border px-3 py-3 align-top">{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

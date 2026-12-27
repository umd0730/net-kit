import { CalendarDays, Send, Trash2, Truck } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useActions } from "@ui/layout/commands"
import { Page, Tabs } from "@ui/layout/page"
import { BulkBar } from "@ui/bulk-bar"
import { Button } from "@ui/button"
import { Calendar } from "@ui/calendar"
import { Dialog } from "@ui/dialog"
import { DateField } from "@ui/date-field"
import { Field, FieldGrid } from "@ui/field"
import { CountLink, FilterBar, useFilter, type FilterDef } from "@ui/filter"
import { Grid, type Column, type Patch } from "@ui/grid"
import { HistoryButtons } from "@ui/history"
import { SearchInput, Textarea } from "@ui/input"
import { EmptyMessage } from "@ui/message"
import { Menu, Popover } from "@ui/popover"
import { Select } from "@ui/select"
import { undo, useToast } from "@ui/toast"
import { formatInt } from "@ui/lib/format"
import { focusFirstError, usePersistentState, useRoute } from "@ui/lib/hooks"
import { matches, toHalfWidth } from "@ui/lib/input"
import { cn } from "@ui/lib/utils"
import { Schedule } from "./schedule"
import { append, lateDays, quotes, suppliers, units, useDesign, useDesignKeys, type Part } from "./store"

const byUnit = (p: Part) => p.unit
const sum = (l: Part[]) => l.reduce((s, p) => s + p.qty * p.price, 0)

export function PartsPage() {
  const { history: h, parts, start, setStart, update, added, clearAdded } = useDesign()
  useDesignKeys()
  const toast = useToast()
  const [tab, setTab] = usePersistentState<"table" | "schedule">("parts-tab", "table")
  const [query, setQuery] = useState("")
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [dialog, setDialog] = useState(false)
  const [picking, setPicking] = useState(false)

  const defs = useMemo<FilterDef<Part>[]>(() => [
    { key: "due", name: "納期", value: (p) => (!p.due ? "未定" : lateDays(p, start) ? "間に合わない" : "間に合う"), order: ["間に合わない", "間に合う", "未定"] },
    { key: "quoted", name: "見積", value: (p) => p.quote, order: [...quotes] },
    { key: "supplier", name: "手配先", value: (p) => p.supplier || "未定", order: [...suppliers, "未定"] },
    { key: "unit", name: "ユニット", value: byUnit, order: units },
  ], [start])
  const { filters, setFilters, shown: filtered, active } = useFilter("parts", defs, parts)
  const shown = useMemo(() => filtered.filter((p) => matches(query, p.drawing, p.name, p.model, p.supplier)), [filtered, query])
  const reset = () => { setQuery(""); setFilters({}) }

  // ほかの画面から部品を指定して開いたときは、絞り込みで隠れないようにして場所を示す
  const [, target] = useRoute()
  const flash = useMemo(() => { const id = added ?? parts.find((p) => p.drawing === target)?.id; return id ? new Set([id]) : undefined }, [added, target])
  useEffect(() => {
    if (!flash) return
    reset(); setTab("table")
    requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector(`[data-row="${[...flash][0]}"]`)?.scrollIntoView({ block: "center" })))
    const id = setTimeout(clearAdded, 1500)
    return () => clearTimeout(id)
  }, [flash])

  const patch = useCallback((ps: Patch[]) => update((l) => l.map((p) => {
    const mine = ps.filter((x) => x.row === p.id)
    if (!mine.length) return p
    const next = { ...p, ...Object.fromEntries(mine.map((x) => [x.key, x.key === "price" || x.key === "qty" ? x.value ?? 0 : x.value])) }
    return mine.some((x) => x.key === "price" && x.value) ? { ...next, quote: "済み" as const } : next
  })), [update])
  const each = (f: (p: Part) => Part) => update((l) => l.map((p) => (selected.has(p.id) ? f(p) : p)))
  const remove = (ids: string[]) => { update((l) => l.filter((p) => !ids.includes(p.id))); setSelected(new Set()); toast(`${ids.length}件を削除しました`, undo(h.undo)) }
  const add = (unit: string) => update((l) => append(l, { unit, name: "", model: "", supplier: "", qty: 1, price: 0, due: null, quote: "見積前" }))
  const move = (ids: string[], unit: string, before: string | null) => update((l) => {
    const moving = ids.map((id) => ({ ...l.find((p) => p.id === id)!, unit })), rest = l.filter((p) => !ids.includes(p.id))
    const next = before !== null ? rest.findIndex((p) => p.id === before) : -1
    const at = next >= 0 ? next : rest.findLastIndex((p) => p.unit === unit) + 1
    return [...rest.slice(0, at), ...moving, ...rest.slice(at)]
  })

  const columns = useMemo<Column<Part>[]>(() => [
    { key: "name", header: "品名", width: 280, main: true, editable: true, value: (p) => p.name, error: (p) => (p.name ? undefined : "品名を入力してください") },
    { key: "drawing", header: "図番", width: 96, editable: true, value: (p) => p.drawing, clean: (s) => toHalfWidth(s).toUpperCase() },
    { key: "model", header: "型式", width: 160, editable: true, value: (p) => p.model, clean: (s) => s.normalize("NFKC").trim() },
    { key: "supplier", header: "手配先", width: 144, type: "select", options: ["", ...suppliers], editable: true, value: (p) => p.supplier, text: (p) => p.supplier || "未定", render: (p) => (p.supplier ? <span className="truncate" title={p.supplier}>{p.supplier}</span> : <span className="text-text-muted">未定</span>) },
    { key: "due", header: "納期", width: 168, type: "date", editable: true, mark: start, value: (p) => p.due, text: (p) => p.due ?? "未定", render: (p) => {
      const late = lateDays(p, start)
      return p.due ? <span className={late ? "font-bold text-warning" : undefined}>{p.due}{late > 0 && ` ${late}日超過`}</span> : <span className="text-text-muted">未定</span>
    } },
    { key: "price", header: "単価", unit: "円", width: 168, type: "number", editable: true, value: (p) => p.price || null, render: (p) => <>{p.quote !== "済み" && <span className={cn(p.price > 0 && "mr-auto", p.quote === "見積前" && "text-text-muted")}>{p.quote}</span>}{p.price > 0 && formatInt(p.price)}</> },
    { key: "qty", header: "数量", width: 72, type: "number", editable: true, value: (p) => p.qty },
    { key: "amount", header: "金額", unit: "円", width: 120, type: "number", value: (p) => p.qty * p.price || null, total: (l) => formatInt(sum(l)) },
  ], [start])

  const targets = parts.filter((p) => selected.has(p.id)), late = parts.filter((p) => lateDays(p, start)).length, unpriced = shown.filter((p) => !p.price).length
  useActions([
    { id: "parts-table", name: "表で見る", run: () => setTab("table") },
    { id: "parts-schedule", name: "納期を時間軸で見る", run: () => setTab("schedule") },
    { id: "parts-late", name: "組立開始に間に合わない部品だけ表示", run: () => setFilters({ due: ["間に合わない"] }) },
    { id: "parts-unquoted", name: "見積前の部品を選択", run: () => { reset(); setTab("table"); setSelected(new Set(parts.filter((p) => p.quote === "見積前").map((p) => p.id))) } },
  ])
  const empty = <EmptyMessage action={<Button onClick={reset}>絞り込みを解除</Button>}>条件に合う部品がありません</EmptyMessage>

  return (
    <Page
      title="部品表"
      tabs={<Tabs label="表示" value={tab} onChange={setTab} options={[{ value: "table", label: "表" }, { value: "schedule", label: "納期" }]} />}
      actions={
        <>
          <HistoryButtons history={h} />
          <Popover align="end" open={picking} onOpenChange={setPicking} trigger={<Button><CalendarDays aria-hidden />組立開始 {start}</Button>}>
            <Calendar value={start} onPick={(v) => { setStart(v); setPicking(false) }} />
          </Popover>
        </>
      }
      tools={
        <>
          <SearchInput label="図番、品名、型式、手配先で検索" value={query} onChange={setQuery} className="w-field-md" />
          <FilterBar defs={defs} rows={parts} filters={filters} onChange={setFilters} />
          {late > 0 && <CountLink tone="warning" onClick={() => setFilters({ due: ["間に合わない"] })} className="ml-auto">組立開始に間に合わない {late}件</CountLink>}
        </>
      }
    >
      {tab === "table" ? (
        <Grid
          id="parts" label="部品表" columns={columns} rows={shown} rowKey={(p) => p.id} rowName={(p) => p.name || p.drawing}
          groupBy={byUnit} groups={active || query.trim() ? units.filter((u) => shown.some((p) => p.unit === u)) : units}
          onPatch={patch} selected={selected} onSelected={setSelected} onMove={move} onAdd={add} onRemove={remove} flash={flash}
          footer={<>{shown.length}件{unpriced > 0 && <span className="text-text-muted">単価のない{unpriced}件は合計に含まない</span>}</>}
          empty={empty}
        />
      ) : shown.length ? <Schedule parts={shown} /> : <div className="flex-1">{empty}</div>}
      {tab === "table" && (
        <BulkBar count={selected.size} onClear={() => setSelected(new Set())}>
          <Button variant="quiet" onClick={() => setDialog(true)}><Send aria-hidden />見積を依頼</Button>
          <Menu trigger={<Button variant="quiet"><Truck aria-hidden />手配先</Button>} items={suppliers.map((s) => ({ label: s, onSelect: () => each((p) => ({ ...p, supplier: s })) }))} />
          <Popover trigger={<Button variant="quiet"><CalendarDays aria-hidden />納期</Button>}><Calendar value={targets[0]?.due ?? null} mark={start} onPick={(v) => each((p) => ({ ...p, due: v }))} /></Popover>
          <Button variant="quiet" className="text-danger" onClick={() => remove([...selected])}><Trash2 aria-hidden />削除</Button>
        </BulkBar>
      )}
      {dialog && (
        <QuoteDialog
          parts={targets} onClose={() => setDialog(false)}
          onSend={(supplier) => {
            // 送った依頼は取り消せない。Ctrl+Z で「見積前」に戻らないように、履歴のすべてに書く
            h.rewrite((b) => ({ ...b, parts: b.parts.map((p) => (selected.has(p.id) ? { ...p, supplier: p.supplier || supplier, quote: "回答待ち" } : p)) }))
            setSelected(new Set()); setDialog(false)
            toast(`${supplier}に${targets.length}件の見積を依頼しました`)
          }}
        />
      )}
    </Page>
  )
}

function QuoteDialog({ parts, onClose, onSend }: { parts: Part[]; onClose: () => void; onSend: (supplier: string) => void }) {
  const [supplier, setSupplier] = useState(() => { const s = [...new Set(parts.map((p) => p.supplier).filter(Boolean))]; return s.length === 1 ? s[0] : "" })
  const [due, setDue] = useState<string | null>(null)
  const [tried, setTried] = useState(false)
  const [sending, setSending] = useState(false)
  const form = useRef<HTMLDivElement>(null)
  const errors = { supplier: supplier ? undefined : "依頼先を選択してください", due: due ? undefined : "回答期限を入力してください" }
  const send = () => {
    setTried(true)
    if (errors.supplier || errors.due) { focusFirstError(form.current); return }
    setSending(true)
    setTimeout(() => onSend(supplier), 800)
  }
  return (
    <Dialog open onOpenChange={(o) => !o && !sending && onClose()} title="見積を依頼" footer={<><Button onClick={onClose} disabled={sending}>キャンセル</Button><Button variant="primary" loading={sending} onClick={send}>見積を依頼</Button></>}>
      <div ref={form} className="flex flex-col gap-4">
        <ul className="border-t border-border">
          {parts.map((p) => <li key={p.id} className="flex justify-between gap-4 border-b border-border py-1"><span>{p.name}{p.quote === "回答待ち" && <span className="pl-2 text-warning">回答待ち</span>}</span><span className="shrink-0">{p.qty}</span></li>)}
        </ul>
        <FieldGrid>
        <Field label="依頼先" error={tried ? errors.supplier : undefined}>{(f) => <Select {...f} value={supplier} onChange={setSupplier} options={suppliers.map((s) => ({ value: s, label: s }))} />}</Field>
        <Field label="回答期限" error={tried ? errors.due : undefined}>{(f) => <DateField {...f} value={due} onChange={setDue} className="w-field-md" />}</Field>
        <Field label="連絡事項">{(f) => <Textarea {...f} />}</Field>
        </FieldGrid>
      </div>
    </Dialog>
  )
}

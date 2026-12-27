import { Save } from "lucide-react"
import { useCallback, useMemo, useState } from "react"
import { useActions } from "@ui/layout/commands"
import { Page } from "@ui/layout/page"
import { BulkBar } from "@ui/bulk-bar"
import { Button } from "@ui/button"
import { CountLink, FilterBar, useFilter, type FilterDef } from "@ui/filter"
import { Grid, type Column, type Patch, type Value } from "@ui/grid"
import { HistoryButtons } from "@ui/history"
import { SearchInput } from "@ui/input"
import { EmptyMessage } from "@ui/message"
import { Popover } from "@ui/popover"
import { undo, useToast } from "@ui/toast"
import { formatFixed } from "@ui/lib/format"
import { useHistory, useShortcut } from "@ui/lib/hooks"
import { matches, toHalfWidth } from "@ui/lib/input"
import { initialMachines, reading, useClock } from "./data"
import { andonWord, useSignals, type Signal } from "./live"

interface Row { id: string; machine: string; record: boolean; name: string; device: string; type: string; scale: number | null; unit: string; low: number | null; high: number | null }
type Key = Exclude<keyof Row, "id" | "machine">
const names: Record<Key, string> = { record: "記録", name: "項目名", device: "デバイス", type: "型", scale: "係数", unit: "単位", low: "下限", high: "上限" }
const types = ["INT16", "UINT16", "INT32", "FLOAT32", "BIT"]

const initial: Row[] = initialMachines.flatMap((m) => m.tags.map((t) => ({ id: `${m.id}-${t.device}`, machine: m.name, record: true, name: t.name, device: t.device, type: t.digits === 0 ? "UINT16" : "INT16", scale: 10 ** -t.digits, unit: t.unit, low: t.low, high: t.high })))
let stored = initial
let serial = 0

/** 確定した値だけを検査する。直し方がわかる文にする */
function errorsOf(rows: Row[]) {
  const errors: Record<string, Partial<Record<Key, string>>> = {}
  const add = (r: Row, k: Key, text: string) => { (errors[r.id] ??= {})[k] ??= text }
  const seen = new Map<string, Row>()
  for (const r of rows) {
    if (!r.name) add(r, "name", "項目名を入力してください")
    if (!r.device) add(r, "device", "デバイスを入力してください")
    else if (!/^(?:[DWRM]|ZR)\d+(?:\.[0-9A-F])?$/.test(r.device)) add(r, "device", "D100 や ZR1000 の形で入力してください")
    const same = `${r.machine} ${r.device}`
    if (r.device && seen.has(same)) add(r, "device", `${seen.get(same)!.name || "ほかの行"}と同じデバイスです`)
    else seen.set(same, r)
    if (r.scale === null) add(r, "scale", "数値を入力してください")
    if (r.low !== null && r.high !== null && r.low >= r.high) add(r, "high", `下限の${r.low}より大きい値を入力してください`)
  }
  return errors
}
const text = (v: Value) => (v === null || v === "" ? "空欄" : v === true ? "する" : v === false ? "しない" : String(v))

export function PlcTagsPage() {
  const clock = useClock()
  const toast = useToast()
  const signals = useSignals()
  // 保存前の変更は、ほかの画面を見て戻っても残す
  const h = useHistory<Row[]>(() => stored, { keep: "plc-tags" })
  const rows = h.value
  const [saved, setSaved] = useState(stored)
  const [saving, setSaving] = useState(false)
  const [query, setQuery] = useState("")
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const errors = useMemo(() => errorsOf(rows), [rows])

  const before = useMemo(() => new Map(saved.map((r) => [r.id, r])), [saved])
  const changes = useMemo(() => {
    const now = new Set(rows.map((r) => r.id))
    return [
      ...rows.flatMap((r) => {
        const old = before.get(r.id)
        if (!old) return [{ id: r.id, key: null as Key | null, machine: r.machine, name: r.name || "名称なし", detail: "追加" }]
        return (Object.keys(names) as Key[]).filter((k) => old[k] !== r[k]).map((k) => ({ id: r.id, key: k as Key | null, machine: r.machine, name: r.name || old.name, detail: `${names[k]} ${text(old[k])} → ${text(r[k])}` }))
      }),
      ...saved.filter((r) => !now.has(r.id)).map((r) => ({ id: r.id, key: null as Key | null, machine: r.machine, name: r.name, detail: "削除" })),
    ]
  }, [rows, saved, before])
  const wrong = Object.values(errors).reduce((n, e) => n + Object.keys(e).length, 0)

  const revert = (id: string, key: Key | null) => h.set((l) => {
    const old = before.get(id)
    if (key) return l.map((r) => (r.id === id ? { ...r, [key]: old![key] } : r))
    if (!old) return l.filter((r) => r.id !== id)
    const next = [...l]
    next.splice(saved.indexOf(old), 0, old)
    return next
  })
  const save = () => {
    if (!changes.length || wrong || saving) return
    setSaving(true)
    setTimeout(() => { setSaving(false); setSaved(rows); stored = rows; toast(`${changes.length}件の変更を保存しました`) }, 500)
  }
  useShortcut("mod+s", save, { whileEditing: true })

  const patch = useCallback((ps: Patch[]) => h.set((l) => {
    const by = new Map<string, Patch[]>()
    for (const p of ps) by.set(p.row, [...(by.get(p.row) ?? []), p])
    return l.map((r) => (by.has(r.id) ? { ...r, ...Object.fromEntries(by.get(r.id)!.map((p) => [p.key, p.value])) } : r))
  }), [h.set])
  const remove = (ids: string[]) => {
    h.set((l) => l.filter((r) => !ids.includes(r.id)))
    setSelected(new Set())
    toast(`${ids.length}件を削除しました`, undo(h.undo))
  }
  const add = (machine: string) => h.set((l) => {
    const last = l.filter((r) => r.machine === machine).at(-1)
    // 直前の行の続きの番地と、同じ型を入れておく
    const device = last?.device.replace(/\d+$/, (d) => String(Number(d) + (last.type === "INT32" || last.type === "FLOAT32" ? 2 : 1))) ?? ""
    const row: Row = { id: `new-${++serial}`, machine, record: true, name: "", device, type: last?.type ?? "INT16", scale: 1, unit: last?.unit ?? "", low: null, high: null }
    const at = l.findLastIndex((r) => r.machine === machine)
    return [...l.slice(0, at + 1), row, ...l.slice(at + 1)]
  })
  const setRecord = (record: boolean) => patch([...selected].map((row) => ({ row, key: "record", value: record })))

  const defs = useMemo<FilterDef<Row>[]>(() => [
    { key: "machine", name: "設備", value: (r) => r.machine, order: initialMachines.map((m) => m.name) },
    { key: "record", name: "記録", value: (r) => (r.record ? "する" : "しない"), order: ["する", "しない"] },
    { key: "type", name: "型", value: (r) => r.type, order: types },
    { key: "state", name: "内容", value: (r) => (errors[r.id] ? "エラーあり" : before.get(r.id) === r ? "変更なし" : "変更あり"), order: ["エラーあり", "変更あり", "変更なし"] },
  ], [errors, before])
  const { filters, setFilters, shown: filtered, active } = useFilter("tags", defs, rows)
  const shown = useMemo(() => filtered.filter((r) => matches(query, r.name, r.device, r.machine)), [filtered, query])

  const columns = useMemo<Column<Row>[]>(() => {
    const base = (key: Key) => ({ key, header: names[key], value: (r: Row) => r[key], error: (r: Row) => errors[r.id]?.[key], changed: (r: Row) => { const o = before.get(r.id); return o ? o[key] !== r[key] : false }, editable: true })
    return [
      { ...base("name"), width: 260, main: true },
      { ...base("device"), width: 112, clean: (s: string) => toHalfWidth(s).toUpperCase() },
      { ...base("type"), width: 112, type: "select" as const, options: types },
      { ...base("scale"), width: 88, type: "number" as const },
      { key: "now", header: "現在値", width: 112, type: "number", value: () => 0, text: (r) => now(r, signals, clock), render: (r) => <span className="text-text-muted">{now(r, signals, clock)}</span> },
      { ...base("unit"), width: 80 },
      { ...base("low"), width: 88, type: "number" as const },
      { ...base("high"), width: 88, type: "number" as const },
      { ...base("record"), width: 72, type: "check" as const },
    ]
  }, [errors, before, signals, clock])

  useActions([
    { id: "tags-save", name: "変更を保存", keys: "mod+s", run: save },
    { id: "tags-error", name: "エラーのある行だけ表示", run: () => setFilters({ state: ["エラーあり"] }) },
    { id: "tags-changed", name: "変更した行だけ表示", run: () => setFilters({ state: ["変更あり"] }) },
  ])
  return (
    <Page
      title="取得項目"
      actions={
        <>
          <HistoryButtons history={h} />
          <Popover align="end" trigger={<Button disabled={!changes.length} className="w-field-sm">変更 {changes.length}件</Button>}>
            <ul className="max-h-palette w-dialog overflow-y-auto p-2">
              {changes.map((c) => (
                <li key={`${c.id}-${c.key}`} className="flex items-center gap-3 border-b border-border py-2 pl-2 last:border-b-0">
                  <span className="min-w-0 flex-1"><span className="font-bold">{c.name}</span> <span className="text-text-muted">{c.machine}</span><br />{c.detail}</span>
                  <Button variant="quiet" onClick={() => revert(c.id, c.key)}>戻す</Button>
                </li>
              ))}
            </ul>
          </Popover>
          <Button variant="primary" loading={saving} onClick={save} disabledReason={wrong ? `エラーが${wrong}件あります` : undefined} disabled={!changes.length}><Save aria-hidden />保存</Button>
        </>
      }
      tools={
        <>
          <SearchInput label="項目名、デバイス、設備で検索" value={query} onChange={setQuery} className="w-field-md" />
          <FilterBar defs={defs} rows={rows} filters={filters} onChange={setFilters} />
          {wrong > 0 && <CountLink tone="danger" onClick={() => setFilters({ state: ["エラーあり"] })} className="ml-auto">エラー {wrong}件</CountLink>}
        </>
      }
    >
      <Grid
        id="tags" label="取得項目" columns={columns} rows={shown} rowKey={(r) => r.id} rowName={(r) => r.name || "名称なし"}
        groupBy={byMachine} groups={active || query.trim() ? undefined : allMachines}
        groupInfo={(l) => addressOf(l[0]?.machine)}
        onPatch={patch} selected={selected} onSelected={setSelected} onAdd={active || query.trim() ? undefined : add} onRemove={remove}
        empty={<EmptyMessage action={<Button onClick={() => { setQuery(""); setFilters({}) }}>絞り込みを解除</Button>}>条件に合う項目がありません</EmptyMessage>}
      />
      <BulkBar count={selected.size} onClear={() => setSelected(new Set())}>
        <Button variant="quiet" onClick={() => setRecord(true)}>記録する</Button>
        <Button variant="quiet" onClick={() => setRecord(false)}>記録しない</Button>
        <Button variant="quiet" className="text-danger" onClick={() => remove([...selected])}>削除</Button>
      </BulkBar>
    </Page>
  )
}
const byMachine = (r: Row) => r.machine
const allMachines = initialMachines.map((m) => m.name)
const addressOf = (name?: string) => initialMachines.find((m) => m.name === name)?.address
/** 係数をかけた後の値。デバイスを直すとすぐ変わるので、正しい番地かその場でわかる */
function now(r: Row, signals: Record<string, Signal>, clock: number) {
  const m = initialMachines.find((x) => x.name === r.machine)!, tag = m.tags.find((t) => t.device === r.device)
  if (signals[m.id].kind === "lost") return andonWord.lost
  const v = tag && reading(m, tag, signals[m.id].kind, Math.floor(clock / 1000) * 1000)
  if (!tag || v == null || r.scale === null) return "−"
  const raw = Math.round(v * 10 ** tag.digits)
  return formatFixed(raw * r.scale, Math.max(0, Math.min(4, Math.round(-Math.log10(Math.abs(r.scale) || 1)))))
}

// 調査の画面で共通に使う、宛先の欄、実行の切り替え、始めるボタン
import { BookOpen, Play, Square } from "lucide-react"
import { useState, type ReactNode } from "react"
import { Button } from "@ui/button"
import { CheckList, ChoiceList } from "@ui/choice"
import { Input, SearchInput } from "@ui/input"
import { Tabs } from "@ui/layout/page"
import { Banner, EmptyMessage } from "@ui/message"
import { formatInt, formatTime } from "@ui/lib/format"
import { matches, toHalfWidth } from "@ui/lib/input"
import { Popover } from "@ui/popover"
import { Progress } from "@ui/progress"
import { TagInput } from "@ui/tag-input"
import { useToast } from "@ui/toast"
import { call, failure } from "./lib/api"
import { cidr, deviceTag, isRange, nicTrouble, rangeOf } from "./lib/net"
import type { Run, Runs } from "./lib/runs"
import { useApp } from "./lib/store"

/** 台帳の機器を選んで、宛先の札にする。single なら1台を選んだところで閉じる */
export function LedgerPicker({ value, onChange, single }: { value: string[]; onChange: (v: string[]) => void; single?: boolean }) {
  const { ledger } = useApp(), [query, setQuery] = useState(""), [open, setOpen] = useState(false)
  const list = ledger.value.devices.filter((d) => d.ip)
  const shown = list.filter((d) => matches(query, d.name, d.ip, d.group, d.place, d.model))
  const tags = shown.map(deviceTag), others = value.filter((v) => !tags.includes(v))
  return (
    <Popover open={open} onOpenChange={setOpen} align="end" trigger={<Button><BookOpen aria-hidden />台帳から選ぶ</Button>}>
      <div className="flex w-pane flex-col">
        <div className="border-b border-border p-2"><SearchInput label="台帳を検索" value={query} onChange={setQuery} className="w-full" /></div>
        <div className="max-h-palette overflow-y-auto p-2">
          {shown.length ? single ? (
            <ChoiceList label="台帳の機器" value={shown.find((d) => value.includes(d.ip))?.id ?? ""} onChange={(id) => { onChange([shown.find((d) => d.id === id)!.ip]); setOpen(false) }} options={shown.map((d) => ({ value: d.id, label: d.name, note: d.ip }))} />
          ) : (
            <CheckList all label="台帳の機器" value={value.filter((v) => tags.includes(v))} onChange={(v) => onChange([...others, ...v])} options={shown.map((d) => ({ value: deviceTag(d), label: d.name, note: d.ip }))} />
          ) : <EmptyMessage>{list.length ? "一致する機器がありません" : "台帳にIPアドレスのある機器がありません"}</EmptyMessage>}
        </div>
      </div>
    </Popover>
  )
}

/** 宛先。IP、範囲、サブネット、台帳の機器を混ぜて入れられる */
export function TargetField({ label, value, onChange, subnet, plain }: { label: string; /** 見出しを別に置くとき */ plain?: boolean; value: string[]; onChange: (v: string[]) => void; /** NIC のサブネットを入れるボタンを出す */ subnet?: boolean }) {
  const { nic, byIp } = useApp(), own = nic?.addresses[0]
  const clean = (s: string) => { const t = toHalfWidth(s).replace(/\s+/g, " "), d = byIp.get(t); return d ? deviceTag(d) : t }
  const range = own && cidr(own.ip, own.prefix)
  return (
    <div className="flex min-w-field-lg flex-1 items-start gap-2">
      {!plain && <span className="flex h-control items-center whitespace-nowrap text-text-muted">{label}</span>}
      {/* 欄の外側に描くフォーカスの枠が切れないように、枠の分だけ広げる */}
      <div className="-m-1 min-w-0 flex-1 overflow-y-auto p-1" style={{ maxHeight: "6.5rem" }}><TagInput aria-label={label} value={value} onChange={onChange} clean={clean} check={(t) => isRange(rangeOf(t))} /></div>
      {subnet && range && !value.includes(range) && <Button onClick={() => onChange([range])}>{range}</Button>}
      <LedgerPicker value={value} onChange={onChange} />
    </div>
  )
}
/** 札の並びを、Rust 側で読める宛先の一覧にする。読めなければ理由を投げる */
export const resolveTargets = (tags: string[]) => call<string[]>("parse_targets", { text: tags.map(rangeOf).join("\n") })
/** 実行の名前。1件なら機器名、複数なら最初の名前と件数 */
export const runName = (tags: string[]) => (tags.length <= 1 ? tags[0] ?? "" : `${tags[0]} ほか${tags.length - 1}件`)

/** 動かした調査を切り替える。2つ以上あるときだけ出す */
export function RunTabs<T>({ runs, list, run }: { runs: Runs<T>; list: Run<T>[]; run?: Run<T> }) {
  if (list.length < 2) return null
  const short = (s: string) => (s.length > 18 ? `${s.slice(0, 17)}…` : s)
  return <div className="min-w-0 overflow-x-auto"><Tabs label="調査の切り替え" value={String(run?.id ?? "")} onChange={(v) => runs.select(Number(v))} options={list.map((r) => ({ value: String(r.id), label: `${formatTime(new Date(r.at))} ${short(r.name)}${r.state === "running" ? "（調査中）" : ""}` }))} /></div>
}

/** 始めるボタンと、動いている間の止めるボタン。幅と場所は変わらない */
export function StartButtons<T>({ runs, run, label, onStart, reason }: { runs: Runs<T>; run?: Run<T>; label: string; onStart: () => void; reason?: string }) {
  const { nic } = useApp()
  return (
    <span className="flex gap-2">
      <Button variant={run?.state === "running" ? "primary" : "default"} disabled={run?.state !== "running"} onClick={() => run && runs.stop(run.id)}><Square aria-hidden />停止</Button>
      <Button variant={run?.state === "running" ? "default" : "primary"} disabledReason={nicTrouble(nic) ?? reason} onClick={onStart}><Play aria-hidden />{label}</Button>
    </span>
  )
}

/** 進み具合。終わった後も同じ場所に残し、表を動かさない。止めたときは、どこまで調べたかを示す */
export function RunProgress({ run, label, value, max, unit, children }: { run?: Run<unknown>; label: string; value: number; max: number; unit?: string; children?: ReactNode }) {
  if (!run) return null
  const cut = run.state === "stopped" && value < max
  return (
    <div className="flex items-center gap-6 border-b border-border px-4 py-2">
      {cut ? <div className="min-w-0 flex-1 pb-1"><p className="flex min-h-control items-center text-warning">途中で停止しました。{label}は {formatInt(value)} / {formatInt(max)}{unit ?? "件"}です</p></div> : <Progress label={label} value={value} max={max} unit={unit} />}
      {children && <div className="shrink-0">{children}</div>}
    </div>
  )
}
export function RunError({ run }: { run?: Run<unknown> }) {
  return run?.error ? <Banner tone="danger">{run.error.message}</Banner> : null
}

/** ポート番号。桁区切りを付けない。0 は空欄で表す */
export function PortInput({ value, onChange, ...props }: { id?: string; "aria-label"?: string; "aria-invalid"?: true; "aria-describedby"?: string; disabled?: boolean; value: number; onChange: (v: number) => void }) {
  return <Input {...props} inputMode="numeric" value={value || ""} onChange={(e) => { const n = Number(toHalfWidth(e.target.value).replace(/\D/g, "")); if (n <= 65535) onChange(n) }} />
}

/** 表の中身を CSV で保存し、結果を知らせる */
export function useCsvSave() {
  const toast = useToast()
  return async (name: string, rows: string[][]) => {
    try {
      const path = await call<string | null>("csv_save", { name, rows })
      if (path) toast(`${path} に保存しました`)
    } catch (e) { toast(`保存に失敗しました。${failure(e).message}`) }
  }
}
export const stamp = (t = Date.now()) => { const d = new Date(t), p = (n: number) => String(n).padStart(2, "0"); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}` }

/** 機器の名前。台帳にあれば名前、なければ「未登録」 */
export function DeviceName({ ip }: { ip: string }): ReactNode {
  const d = useApp().byIp.get(ip)
  return d ? <span className="truncate" title={d.name}>{d.name}</span> : <span className="text-text-muted">未登録</span>
}

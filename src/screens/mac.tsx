import { useEffect, useState } from "react"
import { Grid, type Column } from "@ui/grid"
import { Textarea } from "@ui/input"
import { Page } from "@ui/layout/page"
import { EmptyMessage } from "@ui/message"
import { usePersistentState } from "@ui/lib/hooks"
import { toHalfWidth } from "@ui/lib/input"
import { call, failure, type Vendor } from "../lib/api"
import { useApp } from "../lib/store"

const WHY = { unknown: "一覧にない割り当て", local: "端末が自分で決めたアドレス（メーカー不明）", multicast: "一斉送信用のアドレス", invalid: "MACアドレスとして読み取れません", found: "" }

export function MacScreen() {
  const { info, ledger } = useApp()
  const [text, setText] = usePersistentState("mac-text", ""), [rows, setRows] = useState<Vendor[]>([])
  const all = [...new Set(text.split(/[\n,、\t]/).map(toHalfWidth).filter(Boolean))], lines = all.slice(0, 1000).join("\n"), [error, setError] = useState<string | null>(null), [again, setAgain] = useState(0)
  useEffect(() => {
    let old = false
    if (!lines) { setRows([]); setError(null) }
    else void call<Vendor[]>("vendors", { macs: lines.split("\n") }).then((r) => { if (!old) { setRows(r); setError(null) } }, (e) => { if (!old) setError(failure(e).message) })
    return () => { old = true }
  }, [lines, again])
  const device = (v: Vendor) => (v.mac?.length === 17 ? ledger.value.devices.find((d) => d.mac === v.mac)?.name ?? "" : "")
  const columns: Column<Vendor>[] = [
    { key: "mac", header: "MACアドレス", width: 176, main: true, value: (v) => v.mac ?? v.input },
    { key: "device", header: "台帳の機器名", width: 200, value: device },
    { key: "vendor", header: "メーカー", width: 256, value: (v) => v.vendor ?? "", render: (v) => (v.vendor ? <span className="truncate" title={v.vendor}>{v.vendor}</span> : <span className={v.kind === "invalid" ? "text-danger" : "text-text-muted"}>{WHY[v.kind]}</span>) },
  ]
  return (
    <Page title="MACアドレス検索">
      <div className="flex w-pane shrink-0 flex-col gap-2 border-r border-border p-4">
        <label htmlFor="mac-text" className="font-bold">MACアドレス</label>
        <Textarea id="mac-text" value={text} onChange={(e) => setText(e.target.value)} className="min-h-0 flex-1 resize-none" />
        <p className="text-text-muted">1行に1つ。先頭の6桁だけでも可</p>
      </div>
      <Grid id="mac" label="メーカーの検索結果" columns={columns} rows={rows} rowKey={(v) => v.input} rowName={(v) => v.input} error={error ? { message: error, onRetry: () => setAgain(again + 1) } : undefined} footer={info && <span>{all.length > 1000 && "先頭の1,000件を表示。"}IEEE の割り当て一覧（{info.ouiDate} 時点）</span>} empty={<EmptyMessage>入力すると、メーカーがここに出ます</EmptyMessage>} />
    </Page>
  )
}

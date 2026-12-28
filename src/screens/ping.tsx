import { useMemo, useState } from "react"
import { Download } from "lucide-react"
import { IconButton } from "@ui/button"
import { Grid, type Column } from "@ui/grid"
import { NumberInput } from "@ui/input"
import { Page } from "@ui/layout/page"
import { EmptyMessage } from "@ui/message"
import { Segmented } from "@ui/segmented"
import { formatDate, formatInt, formatTimeSec } from "@ui/lib/format"
import { useToast } from "@ui/toast"
import { failure, type PingEvent, type Reply } from "../lib/api"
import { cn } from "@ui/lib/utils"
import { formatMs } from "../lib/net"
import { Runs, useRuns } from "../lib/runs"
import { seen, useApp, useHandoff, useInputs } from "../lib/store"
import { DeviceName, resolveTargets, RunError, runName, RunProgress, RunTabs, StartButtons, stamp, TargetField, useCsvSave } from "../parts"

interface Line { ip: string; replies: Reply[]; ok: number; sum: number; min: number; max: number; ttl: number | null }
interface Data { count: number; done: number; lines: Map<string, Line> }
const runs = new Runs<Data>()
export const pingRuns = runs

const REASON = { timeout: "応答なし", unreachable: "経路なし", failed: "送信に失敗" } as const
const reason = (r: Reply) => (r.kind === "ok" ? "" : r.kind === "failed" ? r.message : REASON[r.kind])
const rate = (l: Line) => (l.replies.length ? (l.ok / l.replies.length) * 100 : null)

function apply(d: Data, e: PingEvent) {
  const old = d.lines.get(e.ip)!, ok = e.reply.kind === "ok", rtt = e.reply.kind === "ok" ? e.reply.rtt : 0
  d.lines.set(e.ip, { ip: e.ip, replies: [...old.replies, e.reply], ok: old.ok + Number(ok), sum: old.sum + rtt, min: ok ? Math.min(old.min, rtt) : old.min, max: ok ? Math.max(old.max, rtt) : old.max, ttl: e.reply.kind === "ok" ? e.reply.ttl : old.ttl })
  d.done++
  seen.now.set(e.ip, { at: e.at, rtt: ok ? rtt : null })
}

/** 1回ずつの結果。高さが応答時間、×印が応答なし */
function Replies({ line, count, top, alarm }: { line: Line; alarm: boolean; count: number; top: number }) {
  const list = line.replies.slice(-24), n = Math.min(24, Math.max(count, 1)), w = Math.min(8, 160 / n)
  return (
    <svg width={n * w} height={24} role="img" aria-label={`${line.replies.length}回中${line.ok}回応答`}>
      {list.map((r, i) => (r.kind === "ok"
        ? <rect key={i} x={i * w} width={w - 1} y={24 - Math.max(2, (r.rtt / top) * 22)} height={Math.max(2, (r.rtt / top) * 22)} className="fill-brand" />
        : <path key={i} d={`M${i * w} ${16}l${w - 2} ${w - 2}m0 ${2 - w}l${2 - w} ${w - 2}`} strokeWidth="1.5" className={alarm ? "stroke-danger" : "stroke-border-control"} />))}
    </svg>
  )
}

export function PingScreen() {
  const { nic, byIp } = useApp(), toast = useToast(), save = useCsvSave()
  const [form, setForm] = useInputs("ping", { targets: [] as string[], count: 4, intervalMs: 1000, timeoutMs: 1000, size: 32 }), { targets, ...set } = form
  const [only, setOnly] = useState<"all" | "ok" | "part" | "none">("all")
  const { list, run } = useRuns(runs)

  const start = async (tags = targets) => {
    try {
      const ips = await resolveTargets(tags)
      const lines = new Map(ips.map((ip) => [ip, { ip, replies: [], ok: 0, sum: 0, min: Infinity, max: 0, ttl: null }]))
      setOnly("all")
      runs.start<PingEvent>(runName(tags), "ping", { nic: nic!.guid, targets: ips, ...set }, { count: set.count, done: 0, lines }, apply)
    } catch (e) { toast(failure(e).message) }
  }
  useHandoff("ping", (h) => { setForm({ targets: h.targets }); if (h.start && nic) void start(h.targets) })

  const data = run?.data, all = useMemo(() => [...(data?.lines.values() ?? [])], [data])
  const kinds = { all, ok: all.filter((l) => l.ok > 0 && l.ok === l.replies.length), part: all.filter((l) => l.ok > 0 && l.ok < l.replies.length), none: all.filter((l) => l.replies.length > 0 && !l.ok) }, rows = kinds[only]
  // 範囲を調べたときの、台帳にない空きアドレスは異常ではない
  const alarm = (l: Line) => l.ok > 0 || byIp.has(l.ip)
  const top = Math.max(1000, ...all.map((l) => l.max))
  const total = (data?.count ?? 0) * all.length
  const columns: Column<Line>[] = [
    { key: "ip", header: "IPアドレス", width: 144, main: true, value: (l) => l.ip },
    { key: "name", header: "機器名", width: 224, value: (l) => byIp.get(l.ip)?.name ?? "", render: (l) => <DeviceName ip={l.ip} /> },
    { key: "last", header: "最後の結果", width: 120, value: (l) => { const r = l.replies.at(-1); return !r ? null : r.kind === "ok" ? r.rtt : reason(r) },
      render: (l) => { const r = l.replies.at(-1); return !r ? <span className="text-text-muted">待機中</span> : r.kind === "ok" ? <span>{formatMs(r.rtt)} ms</span> : <span className={cn("truncate", alarm(l) ? "text-danger" : "text-text-muted")} title={reason(r)}>{reason(r)}</span> } },
    { key: "each", header: "1回ごと", width: 184, value: (l) => l.ok, render: (l) => <Replies alarm={alarm(l)} line={l} count={data!.count} top={top} /> },
    { key: "rate", header: "成功率", unit: "%", width: 96, type: "number", value: rate, render: (l) => { const r = rate(l); return r === null ? "" : <span className={r === 100 ? "" : alarm(l) ? "text-danger" : "text-text-muted"}>{r.toFixed(r % 1 ? 1 : 0)}</span> } },
    { key: "avg", header: "平均", unit: "ms", width: 88, type: "number", value: (l) => (l.ok ? l.sum / l.ok : null), text: (l) => (l.ok ? formatMs(l.sum / l.ok) : "") },
    { key: "min", header: "最小", unit: "ms", width: 88, type: "number", value: (l) => (l.ok ? l.min : null), text: (l) => (l.ok ? formatMs(l.min) : "") },
    { key: "max", header: "最大", unit: "ms", width: 88, type: "number", value: (l) => (l.ok ? l.max : null), text: (l) => (l.ok ? formatMs(l.max) : "") },
    { key: "ttl", header: "TTL", width: 72, type: "number", value: (l) => l.ttl },
  ]
  const csv = () => save(`Ping_${stamp(run!.at)}.csv`, [["日時", "IPアドレス", "機器名", "送信", "応答", "成功率(%)", "平均(ms)", "最小(ms)", "最大(ms)", "最後の結果"], ...all.map((l) => {
    const last = l.replies.at(-1), d = new Date(run!.at)
    return [`${formatDate(d)} ${formatTimeSec(d)}`, l.ip, byIp.get(l.ip)?.name ?? "", String(l.replies.length), String(l.ok), rate(l)?.toFixed(1) ?? "", ...(l.ok ? [l.sum / l.ok, l.min, l.max].map((v) => (v / 1000).toFixed(3)) : ["", "", ""]), !last ? "" : last.kind === "ok" ? "応答あり" : reason(last)]
  })])

  const number = (key: keyof typeof set, label: string, unit: string, limits: { min: number; max: number; step: number }) => (
    <label className="flex items-center gap-2 whitespace-nowrap"><span className="text-text-muted">{label}</span><span className="w-field-sm"><NumberInput strict unit={unit} limits={limits} value={set[key]} onChange={(v) => v !== null && setForm({ [key]: v })} /></span></label>
  )
  return (
    <Page title="Ping" tabs={<RunTabs runs={runs} list={list} run={run} />} actions={<><IconButton label="結果をCSVで保存" disabled={!all.length} onClick={csv}><Download aria-hidden /></IconButton><StartButtons runs={runs} run={run} label="送信を開始" onStart={() => void start()} reason={targets.length ? undefined : "宛先を入力してください"} /></>}
      tools={<>
        <TargetField subnet label="宛先" value={targets} onChange={(v) => setForm({ targets: v })} />
        <div className="flex w-full flex-wrap items-center gap-4">
          {number("count", "回数", "回", { min: 1, max: 1000, step: 1 })}{number("intervalMs", "間隔", "ms", { min: 0, max: 60000, step: 100 })}{number("timeoutMs", "待ち時間", "ms", { min: 50, max: 60000, step: 100 })}{number("size", "サイズ", "バイト", { min: 0, max: 1472, step: 32 })}
          {all.length > 1 && <Segmented className="ml-auto" label="表示する結果" value={only} onChange={setOnly} options={([["all", "すべて"], ["ok", "すべて応答"], ["part", "一部失敗"], ["none", "応答なし"]] as const).map(([value, label]) => ({ value, label, count: kinds[value].length }))} />}
        </div>
      </>}>
      <div className="flex min-w-0 flex-1 flex-col">
        <RunError run={run} />
        <RunProgress run={run} label="送信" value={data?.done ?? 0} max={total} unit="回" />
        <Grid id="ping" label="Pingの結果" columns={columns} rows={rows} rowKey={(l) => l.ip} rowName={(l) => l.ip}
          footer={all.length > 0 && <span>{formatInt(all.filter((l) => l.ok).length)} / {formatInt(all.length)}件が応答</span>}
          empty={<EmptyMessage>{only !== "all" && all.length ? "当てはまる宛先はありません" : "宛先を入れて送信すると、応答時間と成功率が並びます"}</EmptyMessage>} />
      </div>
    </Page>
  )
}

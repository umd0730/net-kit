import { useMemo, useState } from "react"
import { Download, ListPlus } from "lucide-react"
import { Button, IconButton } from "@ui/button"
import { CheckList, Switch } from "@ui/choice"
import { Grid, type Column } from "@ui/grid"
import { NumberInput } from "@ui/input"
import { Page } from "@ui/layout/page"
import { EmptyMessage } from "@ui/message"
import { Popover } from "@ui/popover"
import { formatDate, formatInt, formatTimeSec } from "@ui/lib/format"
import { toHalfWidth } from "@ui/lib/input"
import { TagInput } from "@ui/tag-input"
import { useToast } from "@ui/toast"
import { call, failure, type PortEvent } from "../lib/api"
import { formatMs, isPorts } from "../lib/net"
import { Runs, useRuns } from "../lib/runs"
import { useApp, useHandoff, useInputs } from "../lib/store"
import { DeviceName, resolveTargets, RunError, runName, RunProgress, RunTabs, StartButtons, stamp, TargetField, useCsvSave } from "../parts"

interface Line { ip: string; ports: Map<number, PortEvent> }
interface Data { ports: number[]; done: number; lines: Map<string, Line> }
const runs = new Runs<Data>()
export const portRuns = runs

/** 工場の機器でよく使うポート。設定で変わるので、あくまで初期値 */
const KNOWN: [string, string][] = [
  ["5007", "MELSEC（SLMP）"], ["5562", "MELSEC（GX Works3）"], ["8501", "KEYENCE KV"], ["9600", "OMRON FINS"], ["44818", "EtherNet/IP"], ["502", "Modbus/TCP"], ["102", "SIEMENS S7"], ["4840", "OPC UA"],
  ["80", "HTTP"], ["443", "HTTPS"], ["21", "FTP"], ["22", "SSH"], ["23", "Telnet"], ["445", "ファイル共有"], ["3389", "リモートデスクトップ"], ["5900", "VNC"],
]
const STATE = { open: "開いている", refused: "拒否", timeout: "応答なし", unreachable: "経路なし", failed: "失敗" } as const
/** 表に列で並べる上限。これを超えたら、開いているポートだけを列にする */
const WIDE = 40

export function PortsScreen() {
  const { nic, byIp } = useApp(), toast = useToast(), save = useCsvSave()
  const [{ targets, ports, timeoutMs }, setForm] = useInputs("ports", { targets: [] as string[], ports: ["5007", "502", "80"], timeoutMs: 1000 })
  const setPorts = (v: string[]) => setForm({ ports: v })
  const [only, setOnly] = useState(false)
  const { list, run } = useRuns(runs)

  const start = async (tags = targets) => {
    try {
      const [ips, numbers] = await Promise.all([resolveTargets(tags), call<number[]>("parse_ports", { text: ports.join("\n") })])
      runs.start<PortEvent>(runName(tags), "ports", { nic: nic!.guid, targets: ips, ports: numbers, timeoutMs }, { ports: numbers, done: 0, lines: new Map(ips.map((ip) => [ip, { ip, ports: new Map() }])) }, (d, e) => {
        d.lines.set(e.ip, { ip: e.ip, ports: new Map(d.lines.get(e.ip)!.ports).set(e.port, e) })
        d.done++
      })
    } catch (e) { toast(failure(e).message) }
  }
  useHandoff("ports", (h) => { setForm({ targets: h.targets }); if (h.start && nic && ports.length) void start(h.targets) })

  const data = run?.data, all = useMemo(() => [...(data?.lines.values() ?? [])], [data])
  const alive = (l: Line) => [...l.ports.values()].some((p) => p.state === "open" || p.state === "refused")
  const rows = only ? all.filter(alive) : all
  const open = new Set(all.flatMap((l) => [...l.ports.values()].filter((p) => p.state === "open").map((p) => p.port)))
  const shown = (data?.ports ?? []).filter((p) => (data!.ports.length <= WIDE || open.has(p))).slice(0, 100)
  const name = (p: number) => KNOWN.find(([k]) => k === String(p))?.[1]
  const columns: Column<Line>[] = [
    { key: "ip", header: "IPアドレス", width: 144, main: true, value: (l) => l.ip },
    { key: "name", header: "機器名", width: 224, value: (l) => byIp.get(l.ip)?.name ?? "", render: (l) => <DeviceName ip={l.ip} /> },
    { key: "open", header: "開いている数", width: 120, type: "number", value: (l) => [...l.ports.values()].filter((p) => p.state === "open").length },
    ...shown.map((p): Column<Line> => ({
      key: String(p), header: name(p) ? `${p} ${name(p)}` : String(p), width: name(p) ? 184 : 120, value: (l) => { const e = l.ports.get(p); return !e ? null : e.state === "open" ? e.took : STATE[e.state] },
      render: (l) => {
        const e = l.ports.get(p)
        if (!e) return <span className="text-text-muted">{run?.state === "running" ? "待機中" : "未確認"}</span>
        return e.state === "open" ? <span className="flex items-center gap-2 font-bold"><span aria-label="開いている" className="size-2 shrink-0 rounded-mark bg-brand" />{formatMs(e.took ?? 0)} ms</span> : <span className="truncate text-text-muted" title={e.message ?? `${name(p) ?? "ポート"} ${p} ${STATE[e.state]}`}>{STATE[e.state]}</span>
      },
    })),
  ]
  const csv = () => save(`ポート確認_${stamp(run!.at)}.csv`, [["日時", "IPアドレス", "機器名", "ポート", "結果", "接続時間(ms)"], ...all.flatMap((l) => [...l.ports.values()].sort((a, b) => a.port - b.port).map((e) => { const d = new Date(run!.at); return [`${formatDate(d)} ${formatTimeSec(d)}`, l.ip, byIp.get(l.ip)?.name ?? "", String(e.port), e.message ?? STATE[e.state], e.took === null ? "" : (e.took / 1000).toFixed(3)] }))])

  return (
    <Page title="ポート確認" tabs={<RunTabs runs={runs} list={list} run={run} />}
      actions={<><IconButton label="結果をCSVで保存" disabled={!all.length} onClick={csv}><Download aria-hidden /></IconButton><StartButtons runs={runs} run={run} label="確認を開始" onStart={() => void start()} reason={!targets.length ? "宛先を入力してください" : !ports.length ? "ポートを入力してください" : undefined} /></>}
      tools={<>
        <TargetField label="宛先" value={targets} onChange={(v) => setForm({ targets: v })} />
        <div className="flex w-full flex-wrap items-start gap-4">
          <div className="flex w-full min-w-field-lg items-start gap-2 md:w-auto md:flex-1">
            <span className="flex h-control items-center whitespace-nowrap text-text-muted">TCPポート</span>
            <TagInput aria-label="TCPポート" value={ports} onChange={setPorts} clean={toHalfWidth} check={isPorts} />
            <Popover align="end" trigger={<Button><ListPlus aria-hidden />よく使うポート</Button>}>
              <div className="max-h-palette w-pane overflow-y-auto p-2">
                <CheckList label="よく使うポート" value={ports.filter((p) => KNOWN.some(([k]) => k === p))} onChange={(v) => setPorts([...ports.filter((p) => !KNOWN.some(([k]) => k === p)), ...v])} options={KNOWN.map(([value, label]) => ({ value, label, note: value }))} />
              </div>
            </Popover>
          </div>
          <label className="flex items-center gap-2 whitespace-nowrap"><span className="text-text-muted">待ち時間</span><span className="w-field-sm"><NumberInput strict unit="ms" limits={{ min: 50, max: 60000, step: 100 }} value={timeoutMs} onChange={(v) => v !== null && setForm({ timeoutMs: v })} /></span></label>
          <Switch label="応答のある機器だけ表示" checked={only} onChange={setOnly} />
        </div>
      </>}>
      <div className="flex min-w-0 flex-1 flex-col">
        <RunError run={run} />
        <RunProgress run={run} label="接続の確認" value={data?.done ?? 0} max={(data?.ports.length ?? 0) * all.length} />
        <Grid id="ports" label="ポート確認の結果" columns={columns} rows={rows} rowKey={(l) => l.ip} rowName={(l) => l.ip}
          footer={all.length > 0 && <span>{data!.ports.length > WIDE ? `${formatInt(data!.ports.length)}ポートのうち、開いている${open.size}ポートを表示` : `${formatInt(all.filter(alive).length)} / ${formatInt(all.length)}台が応答`}</span>}
          empty={<EmptyMessage>{only && all.length ? "応答のある機器はありません" : "宛先とポートを入れて始めると、機器ごとの結果が並びます"}</EmptyMessage>} />
      </div>
    </Page>
  )
}

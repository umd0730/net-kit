import { useMemo, useState, type ReactNode } from "react"
import { BookPlus, Download } from "lucide-react"
import { Button, IconButton } from "@ui/button"
import { BulkBar } from "@ui/bulk-bar"
import { CountLink } from "@ui/filter"
import { Grid, type Column } from "@ui/grid"
import { NumberInput } from "@ui/input"
import { Page } from "@ui/layout/page"
import { Banner, EmptyMessage } from "@ui/message"
import { Menu } from "@ui/popover"
import { formatInt } from "@ui/lib/format"
import { useToast } from "@ui/toast"
import { failure, type ArpEvent, type Owner } from "../lib/api"
import { cidr } from "../lib/net"
import { Runs, useRuns, type Run } from "../lib/runs"
import { handTo, newId, NO_GROUP, useApp, useHandoff, useInputs, type Tool } from "../lib/store"
import { DeviceName, resolveTargets, RunError, runName, RunProgress, RunTabs, StartButtons, stamp, TargetField, useCsvSave } from "../parts"

interface Line { ip: string; owners: Owner[]; own: boolean }
interface Data { method: "npcap" | "windows" | null; done: number; total: number; count: number; lines: Map<string, Line> }
const apply = (d: Data, e: ArpEvent) => {
  if (e.kind === "method") d.method = e.method
  else if (e.kind === "progress") { d.done = Math.max(d.done, e.done); d.total = e.total }
  else d.lines.set(e.ip, { ip: e.ip, owners: e.owners, own: e.own })
}
const order = (l: Line) => l.ip.split(".").reduce((n, x) => n * 256 + Number(x), 0)

/** 探索と重複調査は、同じ問い合わせを使う。回数と見せ方だけが違う */
function useArp(tool: Tool, runs: Runs<Data>, first: number) {
  const { nic } = useApp(), toast = useToast()
  // null の間は、選んだNICと同じネットワークを調べる
  const [{ targets, rounds }, setForm, did] = useInputs(tool, { targets: null as string[] | null, rounds: first })
  const own = nic?.addresses[0], used = targets ?? (own && own.prefix >= 22 ? [cidr(own.ip, own.prefix)] : [])
  const start = async (tags = used) => {
    try {
      const ips = await resolveTargets(tags)
      runs.start<ArpEvent>(runName(tags), "arp", { nic: nic!.guid, targets: ips, rounds }, { method: null, done: 0, total: ips.length * rounds, count: ips.length, lines: new Map() }, apply)
    } catch (e) { toast(failure(e).message) }
  }
  useHandoff(tool, (h) => { setForm({ targets: h.targets }); if (h.start && nic) void start(h.targets) })
  const { list, run } = useRuns(runs)
  const lines = useMemo(() => [...(run?.data.lines.values() ?? [])].sort((a, b) => order(a) - order(b)), [run?.data])
  const tools = <>
    <TargetField subnet label="調べる範囲" value={used} onChange={(v) => setForm({ targets: v })} />
    <label className="flex items-center gap-2 whitespace-nowrap"><span className="text-text-muted">繰り返し</span><span className="w-field-sm"><NumberInput strict unit="回" limits={{ min: 1, max: 100, step: 1 }} value={rounds} onChange={(v) => v !== null && setForm({ rounds: v })} /></span></label>
  </>
  /** 途中で止めた。残りは調べていない */
  const cut = run?.state === "stopped" && run.data.done < run.data.total
  return { list, run, lines, start, tools, cut, did, reason: used.length ? undefined : "調べる範囲を入力してください" }
}

const ArpProgress = ({ run, children }: { run?: Run<Data>; children: ReactNode }) => <RunProgress run={run} label="問い合わせ" value={run?.data.done ?? 0} max={run?.data.total ?? 0} unit="回">{children}</RunProgress>

/** 台帳の MAC アドレスと食い違っているか */
const differs = (l: Line, mac?: string) => !!mac && !l.owners.some((o) => o.mac === mac)

const arpRuns = new Runs<Data>()
export function ArpScreen() {
  const { byIp, ledger, nic } = useApp(), toast = useToast(), save = useCsvSave()
  const { list, run, lines, start, tools, cut, did, reason } = useArp("arp", arpRuns, 2)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [only, setOnly] = useState(false)
  const fresh = lines.filter((l) => !byIp.has(l.ip) && !l.own), rows = only ? fresh : lines
  const add = (group: string) => {
    const list = lines.filter((l) => selected.has(l.ip) && !byIp.has(l.ip))
    ledger.set((v) => ({ groups: v.groups.includes(group) ? v.groups : [...v.groups, group], devices: [...v.devices, ...list.map((l) => ({ id: newId(), group, name: l.ip, ip: l.ip, mac: l.owners[0].mac, maker: l.owners[0].vendor ?? "", model: "", place: "", note: "" }))] }))
    setSelected(new Set())
    toast(`${list.length}件を「${group}」に登録しました`, did(ledger.undo, ledger.redo))
  }
  const picked = lines.filter((l) => selected.has(l.ip) && !byIp.has(l.ip)).length
  const columns: Column<Line>[] = [
    { key: "ip", header: "IPアドレス", width: 144, main: true, value: (l) => order(l), text: (l) => l.ip },
    { key: "check", header: "確認", width: 152, value: (l) => (l.owners.length > 1 ? 0 : differs(l, byIp.get(l.ip)?.mac) ? 1 : 2), text: (l) => (l.owners.length > 1 ? "重複の疑い" : differs(l, byIp.get(l.ip)?.mac) ? "台帳のMACと違う" : ""),
      render: (l) => (l.owners.length > 1 ? <CountLink tone="danger" className="px-0" title="この1件をIP重複調査で調べる" onClick={() => handTo("duplicate", [l.ip], true)}>重複の疑い</CountLink> : differs(l, byIp.get(l.ip)?.mac) && <span className="text-warning">台帳のMACと違う</span>) },
    { key: "mac", header: "MACアドレス", width: 176, value: (l) => l.owners[0].mac },
    { key: "vendor", header: "メーカー（推定）", width: 272, value: (l) => l.owners[0].vendor ?? "", render: (l) => l.owners[0].vendor ? <span className="truncate" title={l.owners[0].vendor}>{l.owners[0].vendor}</span> : <span className="text-text-muted">不明</span> },
    { key: "name", header: "台帳の機器名", width: 240, value: (l) => (l.own ? "このPC" : byIp.get(l.ip)?.name ?? ""), render: (l) => (l.own ? "このPC" : <DeviceName ip={l.ip} />) },
  ]
  const csv = () => save(`ARP探索_${stamp(run!.at)}.csv`, [["IPアドレス", "MACアドレス", "メーカー（推定）", "台帳の機器名"], ...lines.map((l) => [l.ip, l.owners.map((o) => o.mac).join(" "), l.owners[0].vendor ?? "", l.own ? "このPC" : byIp.get(l.ip)?.name ?? ""])])
  return (
    <Page title="ARP探索" tabs={<RunTabs runs={arpRuns} list={list} run={run} />} actions={<><IconButton label="結果をCSVで保存" disabled={!lines.length} onClick={csv}><Download aria-hidden /></IconButton><StartButtons runs={arpRuns} run={run} label="探索を開始" onStart={() => { setSelected(new Set()); void start() }} reason={reason} /></>}
      tools={tools}>
      <div className="relative flex min-w-0 flex-1 flex-col">
        <RunError run={run} /><ArpProgress run={run}>{(fresh.length > 0 || only) && <CountLink tone="warning" aria-pressed={only} onClick={() => setOnly(!only)}>{only ? `すべて ${lines.length}件を表示` : `台帳に未登録 ${fresh.length}件`}</CountLink>}</ArpProgress>
        <Grid id="arp" label="見つかった機器" columns={columns} rows={rows} rowKey={(l) => l.ip} rowName={(l) => l.ip} selected={selected} onSelected={setSelected}
          footer={run && <span>{cut ? "停止するまでに" : `${formatInt(run.data.count)}件のアドレスを調べ、`}{formatInt(lines.length)}台が応答</span>}
          empty={<EmptyMessage>{only ? "未登録の機器はありません" : cut ? "停止するまでに、応答した機器はありません" : run && run.state !== "running" && !run.error ? "応答した機器はありません" : `${nic ? `「${nic.name}」と` : ""}同じネットワークにある機器を探します`}</EmptyMessage>} />
        <BulkBar count={selected.size} onClear={() => setSelected(new Set())}>
          <Menu trigger={<Button variant="quiet" disabled={!picked}><BookPlus aria-hidden />{picked ? `未登録の${picked}件を台帳に登録` : "登録済み"}</Button>} items={[...new Set([...ledger.value.groups, NO_GROUP])].map((g) => ({ label: g, onSelect: () => add(g) }))} />
        </BulkBar>
      </div>
    </Page>
  )
}

const duplicateRuns = new Runs<Data>()
export function DuplicateScreen() {
  const { byIp } = useApp(), save = useCsvSave()
  const { list, run, lines, start, tools, cut, reason } = useArp("duplicate", duplicateRuns, 10)
  const [only, setOnly] = useState(false)
  const level = (l: Line) => (l.owners.length > 1 ? 0 : differs(l, byIp.get(l.ip)?.mac) ? 1 : 2)
  const word = ["重複の疑い", "台帳のMACと違う", "1台だけ"]
  const sorted = [...lines].sort((a, b) => level(a) - level(b)), bad = sorted.filter((l) => level(l) === 0)
  const owner = (i: number): Column<Line> => ({ key: `owner${i}`, header: i ? "2台目に応答したMAC" : "応答したMAC", width: 224, value: (l) => l.owners[i]?.mac ?? "", render: (l) => { const o = l.owners[i]; return o && <span title={`${o.count}回応答`}>{o.mac}<span className="text-text-muted">　{o.count}回</span></span> } })
  const vendor = (i: number): Column<Line> => ({ key: `vendor${i}`, header: i ? "2台目のメーカー" : "メーカー（推定）", width: 184, value: (l) => (l.owners[i] ? l.owners[i].vendor ?? "不明" : "") })
  const columns: Column<Line>[] = [
    { key: "ip", header: "IPアドレス", width: 144, main: true, value: (l) => order(l), text: (l) => l.ip },
    { key: "level", header: "判定", width: 136, value: level, text: (l) => word[level(l)], render: (l) => <span className={["font-bold text-danger", "text-warning", "text-text-muted"][level(l)]}>{word[level(l)]}</span> },
    owner(0),
    { key: "known", header: "台帳のMAC", width: 184, value: (l) => byIp.get(l.ip)?.mac ?? "" },
    owner(1),
    vendor(1),
    { key: "name", header: "台帳の機器名", width: 200, value: (l) => byIp.get(l.ip)?.name ?? "", render: (l) => (l.own && l.owners.length === 1 ? "このPC" : <DeviceName ip={l.ip} />) },
    vendor(0),
    { key: "more", header: "ほか", width: 72, type: "number", value: (l) => (l.owners.length > 2 ? l.owners.length - 2 : null) },
  ]
  const csv = () => save(`IP重複調査_${stamp(run!.at)}.csv`, [["IPアドレス", "判定", "台帳の機器名", "台帳のMACアドレス", "応答したMACアドレス", "メーカー（推定）", "応答した回数"], ...sorted.flatMap((l) => l.owners.map((o) => [l.ip, word[level(l)], byIp.get(l.ip)?.name ?? "", byIp.get(l.ip)?.mac ?? "", o.mac, o.vendor ?? "", String(o.count)]))])
  return (
    <Page title="IP重複調査" tabs={<RunTabs runs={duplicateRuns} list={list} run={run} />} actions={<><IconButton label="結果をCSVで保存" disabled={!lines.length} onClick={csv}><Download aria-hidden /></IconButton><StartButtons runs={duplicateRuns} run={run} label="調査を開始" onStart={() => void start()} reason={reason} /></>}
      tools={tools}>
      <div className="flex min-w-0 flex-1 flex-col">
        <RunError run={run} />
        {run?.data.method === "windows" && <Banner>Npcap がないため、1回の問い合わせで先に答えた1台しかわかりません。重複を確かめるには Npcap を入れてください</Banner>}
        <ArpProgress run={run}>{(bad.length > 0 || only) && <CountLink tone="danger" aria-pressed={only} onClick={() => setOnly(!only)}>{only ? `すべて ${lines.length}件を表示` : `重複の疑い ${bad.length}件`}</CountLink>}</ArpProgress>
        <Grid id="duplicate" label="IP重複の調査結果" columns={columns} rows={only ? bad : sorted} rowKey={(l) => l.ip} rowName={(l) => l.ip}
          footer={run && <span className={cut && !bad.length ? "text-warning" : ""}>{cut ? `停止するまでに${formatInt(lines.length)}件が応答。${bad.length ? "" : "重複がないとは言い切れません"}` : `${formatInt(run.data.count)}件のアドレスを調べ、${formatInt(lines.length)}件が応答。${bad.length || run.state === "running" ? "" : run.data.method === "windows" ? "重複の有無は確かめられていません" : "重複の疑いはなし"}`}</span>}
          empty={<EmptyMessage>{cut ? "停止するまでに、応答した機器はありません" : run && run.state !== "running" && !run.error ? "応答した機器はありません" : "同じIPアドレスに2台以上が答えるかを、繰り返し問い合わせて調べます"}</EmptyMessage>} />
      </div>
    </Page>
  )
}
export { arpRuns, duplicateRuns }

import { useEffect, useMemo, useState } from "react"
import { Activity, Copy, Download, FolderPlus, MessagesSquare, Pencil, Plus, ScanSearch, Send, Trash2, Unplug, Upload } from "lucide-react"
import { Button, IconButton } from "@ui/button"
import { BulkBar } from "@ui/bulk-bar"
import { Dialog } from "@ui/dialog"
import { Field } from "@ui/field"
import { Grid, type Column, type Patch } from "@ui/grid"
import { HistoryButtons } from "@ui/history"
import { Input, SearchInput } from "@ui/input"
import { Page } from "@ui/layout/page"
import { EmptyMessage } from "@ui/message"
import { Menu } from "@ui/popover"
import { undo, useToast } from "@ui/toast"
import { formatInt, formatTime } from "@ui/lib/format"
import { useRoute, useShortcut } from "@ui/lib/hooks"
import { isComposing, matches, toHalfWidth } from "@ui/lib/input"
import { call, failure, type Device, type Vendor } from "../lib/api"
import { readLedger, writeLedger, type Import } from "../lib/ledger-csv"
import { cleanMac, deviceTag, formatMs, isIp, isMac } from "../lib/net"
import { handTo, newId, NO_GROUP, seen, useApp, useShared, type Tool } from "../lib/store"
import { stamp, useCsvSave } from "../parts"

const keyOf = (d: Device) => d.id, nameOf = (d: Device) => d.name || "名称なし", groupOf = (d: Device) => d.group

/** 設備の名前を入れる。from があれば名前を直し、なければ足す */
function GroupDialog({ from, groups, onClose, onSave }: { from: string | null; groups: string[]; onClose: () => void; onSave: (name: string) => void }) {
  const [name, setName] = useState(from ?? ""), [tried, setTried] = useState(false), t = name.trim()
  const error = !t ? "設備名を入力してください" : t !== from && groups.includes(t) ? "同じ名前の設備があります" : undefined
  const save = () => { setTried(true); if (!error) onSave(t) }
  return (
    <Dialog open onOpenChange={onClose} title={from ? "設備名を編集" : "設備を追加"} footer={<><Button onClick={onClose}>キャンセル</Button><Button variant="primary" onClick={save}>{from ? "保存" : "追加"}</Button></>}>
      <Field label="設備名" error={tried ? error : undefined}>{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !isComposing(e)) save() }} />}</Field>
    </Dialog>
  )
}

function ImportDialog({ file, result, onClose, onApply }: { file: string; result: Import; onClose: () => void; onApply: () => void }) {
  const { added, updated, same, problems } = result
  return (
    <Dialog open onOpenChange={onClose} title={`${file} を取り込む`} footer={<><Button onClick={onClose}>キャンセル</Button><Button variant="primary" disabled={!added && !updated} onClick={onApply}>{added + updated ? `${formatInt(added + updated)}件を取り込む` : "取り込む行がありません"}</Button></>}>
      <dl>{([["追加", added], ["更新（設備と機器名が同じ）", updated], ["台帳と同じ", same]] as const).map(([k, n]) => <div key={k} className="flex justify-between border-b border-border py-2"><dt className="text-text-muted">{k}</dt><dd>{formatInt(n)}件</dd></div>)}</dl>
      {updated > 0 && <p className="pt-3 text-text-muted">CSVで空欄の項目は、台帳の値を残します</p>}
      {problems.length > 0 && (
        <section className="pt-4">
          <h3 className="pb-1 font-bold text-warning">確認が必要な行 {formatInt(problems.length)}件</h3>
          <ul>{problems.slice(0, 50).map((p, i) => <li key={i} className="flex gap-3 border-b border-border py-2"><span className="w-12 shrink-0 text-right text-text-muted">{p.line}行目</span>{p.text}</li>)}</ul>
          {problems.length > 50 && <p className="pt-2 text-text-muted">ほか {formatInt(problems.length - 50)}件</p>}
        </section>
      )}
    </Dialog>
  )
}

export function LedgerScreen() {
  const { ledger, watches } = useApp(), toast = useToast(), save = useCsvSave(), last = useShared(seen), [, target] = useRoute()
  const { groups, devices } = ledger.value
  const [query, setQuery] = useState(""), [selected, setSelected] = useState<Set<string>>(new Set()), [added, setAdded] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ from: string | null } | null>(null), [file, setFile] = useState<{ name: string; result: Import } | null>(null)
  useShortcut("mod+z", ledger.undo); useShortcut("mod+shift+z", ledger.redo); useShortcut("mod+y", ledger.redo)
  // 検索から機器を選んで来たとき
  useEffect(() => { const d = devices.find((x) => x.id === target); if (d) { setQuery(""); setSelected(new Set([d.id])); requestAnimationFrame(() => document.querySelector('[role="row"][aria-selected="true"]')?.scrollIntoView({ block: "center" })) } }, [target])

  const shown = query ? devices.filter((d) => matches(query, d.name, d.ip, d.mac, d.maker, d.model, d.place, d.note, d.group)) : devices
  const names = [...groups, ...(devices.some((d) => !groups.includes(d.group)) || !groups.length ? [NO_GROUP] : [])].filter((g, i, all) => all.indexOf(g) === i)
  const watched = useMemo(() => new Map(watches.filter((w) => w.watch.enabled).map((w) => [w.watch.host, w])), [watches])
  // 別の設備どうしなら同じIPアドレスでもよい。同じ設備の中だけ調べる
  const twice = useMemo(() => { const m = new Map<string, Device[]>(); for (const d of devices) if (d.ip) m.set(`${d.group} ${d.ip}`, [...(m.get(`${d.group} ${d.ip}`) ?? []), d]); return m }, [devices])
  const other = (d: Device) => twice.get(`${d.group} ${d.ip}`)?.find((x) => x !== d)

  const patch = (list: Patch[]) => {
    ledger.set((v) => ({ ...v, devices: v.devices.map((d) => list.filter((p) => p.row === d.id).reduce((x, p) => ({ ...x, [p.key]: String(p.value ?? "") }), d)) }))
    // MACアドレスを入れたら、空のメーカー欄を埋める
    const macs = list.filter((p) => p.key === "mac" && isMac(String(p.value)) && !devices.find((d) => d.id === p.row)?.maker)
    if (macs.length) void call<Vendor[]>("vendors", { macs: macs.map((p) => p.value) }).then((found) => {
      const maker = new Map(macs.map((p, i) => [`${p.row} ${p.value}`, found[i]?.vendor]))
      ledger.rewrite((v) => ({ ...v, devices: v.devices.map((d) => { const m = !d.maker && maker.get(`${d.id} ${d.mac}`); return m ? { ...d, maker: m } : d }) }))
    }, () => {})
  }
  const add = (group: string) => {
    const d: Device = { id: newId(), group, name: "", ip: "", mac: "", maker: "", model: "", place: "", note: "" }
    setQuery("")
    ledger.set((v) => ({ groups: v.groups.includes(group) ? v.groups : [...v.groups, group], devices: [...v.devices, d] }))
    setAdded(d.id)
  }
  const remove = (ids: string[]) => {
    ledger.set((v) => ({ ...v, devices: v.devices.filter((d) => !ids.includes(d.id)) }))
    setSelected(new Set())
    toast(`${ids.length}件を削除しました`, undo(ledger.undo))
  }
  const move = (ids: string[], group: string, before: string | null) => ledger.set((v) => {
    const moved = v.devices.filter((d) => ids.includes(d.id)).map((d) => ({ ...d, group })), rest = v.devices.filter((d) => !ids.includes(d.id))
    const found = rest.findIndex((d) => d.id === before), i = found < 0 ? rest.length : found
    return { groups: v.groups.includes(group) ? v.groups : [...v.groups, group], devices: [...rest.slice(0, i), ...moved, ...rest.slice(i)] }
  })
  const saveGroup = (name: string) => {
    const from = editing!.from
    ledger.set((v) => from === null ? { ...v, groups: [...v.groups, name] } : { groups: v.groups.map((g) => (g === from ? name : g)), devices: v.devices.map((d) => (d.group === from ? { ...d, group: name } : d)) })
    setEditing(null)
  }
  const removeGroup = (g: string) => {
    const n = devices.filter((d) => d.group === g).length
    ledger.set((v) => ({ groups: v.groups.filter((x) => x !== g), devices: v.devices.map((d) => (d.group === g ? { ...d, group: NO_GROUP } : d)) }))
    toast(n ? `「${g}」を削除し、${n}件を「${NO_GROUP}」に移しました` : `「${g}」を削除しました`, undo(ledger.undo))
  }
  const open = async () => {
    try {
      const csv = await call<{ name: string; rows: string[][] } | null>("csv_open")
      if (!csv) return
      const result = readLedger(csv.rows, ledger.value)
      if (typeof result === "string") toast(`${csv.name} を取り込めません。${result}`)
      else setFile({ name: csv.name, result })
    } catch (e) { toast(`CSVの読み込みに失敗しました。${failure(e).message}`) }
  }

  const text = (key: "maker" | "model" | "place" | "note", header: string, width: number): Column<Device> => ({ key, header, width, editable: true, value: (d) => d[key] })
  const columns: Column<Device>[] = [
    { key: "name", header: "機器名", width: 280, main: true, editable: true, value: (d) => d.name, error: (d) => (d.name ? undefined : "機器名を入力してください") },
    { key: "ip", header: "IPアドレス", width: 136, editable: true, clean: toHalfWidth, value: (d) => d.ip, error: (d) => (!d.ip ? undefined : !isIp(d.ip) ? "192.168.0.10 の形で入力してください" : other(d) ? `「${nameOf(other(d)!)}」と同じIPアドレスです` : undefined) },
    { key: "last", header: "応答", width: 144, value: (d) => watched.get(d.ip)?.last?.rtt ?? last.get(d.ip)?.rtt ?? null, render: (d) => {
      const w = watched.get(d.ip), s = w?.last ?? last.get(d.ip)
      if (!d.ip || !s) return <span className="text-text-muted">{d.ip ? "未確認" : ""}</span>
      const when = <span className="text-text-muted">{w ? "監視中" : formatTime(new Date(s.at))}</span>
      return <span className="flex w-full items-center justify-between gap-2">{w?.state === "down" ? <span className="text-danger">通信断</span> : s.rtt === null ? <span className="text-danger">応答なし</span> : <span>{formatMs(s.rtt)} ms</span>}{when}</span>
    } },
    { key: "mac", header: "MACアドレス", width: 176, editable: true, clean: cleanMac, value: (d) => d.mac, error: (d) => (!d.mac || isMac(d.mac) ? undefined : "12桁の16進数で入力してください") },
    text("maker", "メーカー", 136), text("model", "型式", 144), text("place", "設置場所", 136), text("note", "備考", 200),
  ]
  const picked = devices.filter((d) => selected.has(d.id)), usable = picked.filter((d) => isIp(d.ip)), tags = usable.map(deviceTag)
  const tool = (t: Tool, label: string, Icon: typeof Send, start = false, one = false) => (
    <Button variant="quiet" disabledReason={!usable.length ? "IPアドレスのある機器を選んでください" : one && usable.length > 1 ? "1台だけ選んでください" : undefined} onClick={() => handTo(t, tags, start)}><Icon aria-hidden />{label}</Button>
  )
  return (
    <Page title="管理台帳"
      actions={<>
        <HistoryButtons history={ledger} />
        <Button variant="quiet" onClick={() => void open()}><Upload aria-hidden />CSVを取り込む</Button>
        <Button variant="quiet" disabled={!shown.length} onClick={() => void save(`管理台帳_${stamp()}.csv`, writeLedger(shown))}><Download aria-hidden />CSVで保存</Button>
        <Button variant="primary" onClick={() => add(names[0])}><Plus aria-hidden />機器を追加</Button>
      </>}
      tools={<>
        <SearchInput label="台帳を検索" value={query} onChange={setQuery} />
        <span className="ml-auto flex gap-1">
          <Button variant="quiet" onClick={() => setEditing({ from: null })}><FolderPlus aria-hidden />設備を追加</Button>
          {groups.length > 0 && <Menu align="end" trigger={<Button variant="quiet"><Pencil aria-hidden />設備名を編集</Button>} items={groups.map((g) => ({ label: g, onSelect: () => setEditing({ from: g }) }))} />}
          {groups.length > 0 && <Menu align="end" trigger={<IconButton label="設備を削除"><Trash2 aria-hidden /></IconButton>} items={groups.map((g) => ({ label: g, danger: true, onSelect: () => removeGroup(g) }))} />}
        </span>
      </>}>
      <div className="relative flex min-w-0 flex-1 flex-col">
        <Grid id="ledger" label="管理台帳" columns={columns} rows={shown} rowKey={keyOf} rowName={nameOf} groupBy={groupOf} groups={query ? names.filter((g) => shown.some((d) => d.group === g)) : names}
          onPatch={patch} onAdd={add} onMove={query ? undefined : move} onRemove={remove} added={added} selected={selected} onSelected={setSelected}
          footer={<span>{query ? `${formatInt(shown.length)} / ${formatInt(devices.length)}件` : `${formatInt(devices.length)}件`}</span>}
          empty={<EmptyMessage>{query ? "一致する機器がありません" : "機器を追加するか、CSVを取り込んでください"}</EmptyMessage>} />
        <BulkBar count={selected.size} onClear={() => setSelected(new Set())}>
          {tool("ping", "Ping", Send, true)}{tool("ports", "ポート確認", Unplug)}{tool("duplicate", "IP重複調査", Copy)}{tool("capture", "キャプチャ", ScanSearch)}{tool("monitor", "監視に追加", Activity)}{tool("comm", "通信テスト", MessagesSquare, false, true)}
          <IconButton label="選んだ機器を削除" keys="del" onClick={() => remove([...selected])}><Trash2 aria-hidden /></IconButton>
        </BulkBar>
      </div>
      {editing && <GroupDialog from={editing.from} groups={names} onClose={() => setEditing(null)} onSave={saveGroup} />}
      {file && <ImportDialog file={file.name} result={file.result} onClose={() => setFile(null)} onApply={() => { ledger.set(file.result.next); setFile(null); toast(`${formatInt(file.result.added + file.result.updated)}件を取り込みました`, undo(ledger.undo)) }} />}
    </Page>
  )
}

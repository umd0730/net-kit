import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Download, Pause, Play, Plus, Trash2 } from "lucide-react"
import { Button, IconButton } from "@ui/button"
import { Timeline, useTimeView } from "@ui/chart/timeline"
import { Switch } from "@ui/choice"
import { Details } from "@ui/details"
import { Dialog } from "@ui/dialog"
import { Field, FieldGrid } from "@ui/field"
import { CountLink } from "@ui/filter"
import { Grid, type Column } from "@ui/grid"
import { Input, NumberInput } from "@ui/input"
import { Inspector, Page, Section, Tabs } from "@ui/layout/page"
import { EmptyMessage } from "@ui/message"
import { Menu } from "@ui/popover"
import { Segmented } from "@ui/segmented"
import { useToast } from "@ui/toast"
import { formatDate, formatInt, formatTimeSec } from "@ui/lib/format"
import { usePersistentState, useWidth } from "@ui/lib/hooks"
import { linear, ticks } from "@ui/lib/scale"
import { cn } from "@ui/lib/utils"
import { call, failure, listen, type Bucket, type MonitorEvent, type Outage, type Watch, type WatchState } from "../lib/api"
import { formatMs, formatSpan, isRange, nicTrouble, rangeOf } from "../lib/net"
import { useActs, useApp, useHandoff } from "../lib/store"
import { PortInput, resolveTargets, stamp, TargetField, useCsvSave } from "../parts"

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
const LEFT = 256, RIGHT = 112, ROW = 56
const SPANS = [[10 * MIN, "10分"], [HOUR, "1時間"], [8 * HOUR, "8時間"], [DAY, "24時間"], [7 * DAY, "7日"]] as const
const STEPS = [1, 2, 5, 10, 30, 60, 120, 300, 600, 1800, 3600, 7200, 21600].map((s) => s * 1000)
const STATE = { waiting: "確認中", up: "正常", down: "通信断", stopped: "停止中" }
const when = (t: number) => { const d = new Date(t); return `${formatDate(d)} ${formatTimeSec(d)}` }
const endOf = (o: Outage) => o.upAt ?? o.stoppedAt
const way = (w: Watch) => (w.method === "tcp" ? `${w.host}:${w.port}` : w.host)

function useOutages(from: number, to: number) {
  const [list, setList] = useState<Outage[]>([]), [error, setError] = useState<string | null>(null)
  const load = useCallback(() => call<Outage[]>("monitor_outages", { from: Math.floor(from), to: Math.ceil(to) }).then((l) => { setList(l); setError(null) }, (e) => setError(failure(e).message)), [from, to])
  useEffect(() => { void load() }, [load])
  useEffect(() => listen<MonitorEvent>("monitor", (e) => { if (e.kind === "outage") void load() }), [load])
  return { list, error, load }
}

/* ---------- 追加と編集 ---------- */
type Settings = Pick<Watch, "method" | "port" | "intervalMs" | "timeoutMs" | "fails">
const FIRST: Settings = { method: "ping", port: 502, intervalMs: 1000, timeoutMs: 1000, fails: 3 }
function SettingsFields({ value, onChange }: { value: Settings; onChange: (v: Settings) => void }) {
  const number = (key: "intervalMs" | "timeoutMs" | "fails", label: string, unit: string, limits: { min: number; max: number; step: number }) => (
    <Field label={label}>{(p) => <NumberInput {...p} strict unit={unit} limits={limits} value={value[key]} onChange={(v) => v !== null && onChange({ ...value, [key]: v })} />}</Field>
  )
  return (
    <FieldGrid columns={2}>
      <Field label="確かめ方">{() => <Segmented label="確かめ方" value={value.method} onChange={(method) => onChange({ ...value, method })} options={[{ value: "ping", label: "Ping" }, { value: "tcp", label: "TCP接続" }]} />}</Field>
      <Field label="TCPポート" error={value.method === "tcp" && !value.port ? "1〜65535 を入力してください" : undefined}>{(p) => <PortInput {...p} disabled={value.method === "ping"} value={value.port} onChange={(port) => onChange({ ...value, port })} />}</Field>
      {number("intervalMs", "間隔", "ms", { min: 200, max: 3_600_000, step: 100 })}
      {number("timeoutMs", "待ち時間", "ms", { min: 50, max: 60_000, step: 100 })}
      {number("fails", "通信断とみなす連続失敗", "回", { min: 1, max: 100, step: 1 })}
    </FieldGrid>
  )
}
function AddDialog({ first, did, onClose }: { first: string[]; did: ReturnType<typeof useActs>; onClose: () => void }) {
  const { nic, watches, setWatches, byIp } = useApp(), toast = useToast()
  const [targets, setTargets] = useState(first), [set, setSet] = usePersistentState<Settings>("monitor-new", FIRST), [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      const ips = await resolveTargets(targets), port = set.method === "tcp" ? set.port : 0
      const old = (ip: string) => watches.find(({ watch: w }) => w.host === ip && w.method === set.method && w.port === port && w.nic === nic!.guid)?.watch
      const fresh = ips.filter((ip) => !old(ip)), paused = ips.flatMap((ip) => { const w = old(ip); return w && !w.enabled ? [w] : [] }), kept = ips.length - fresh.length - paused.length
      const list = [...fresh.map((host): Watch => ({ id: 0, name: byIp.get(host)?.name ?? host, host, nic: nic!.guid, enabled: true, ...set, port })), ...paused.map((w) => ({ ...w, enabled: true }))]
      const now = list.length ? await call<WatchState[]>("monitor_save", { list }) : watches, added = now.filter(({ watch: w }) => !watches.some((o) => o.watch.id === w.id)).map(({ watch }) => watch.id)
      setWatches(now)
      const undo = async () => {
        try {
          if (paused.length) setWatches(await call<WatchState[]>("monitor_save", { list: paused }))
          if (added.length) setWatches(await call<WatchState[]>("monitor_remove", { ids: added }))
        } catch (e) { toast(failure(e).message) }
      }
      const text = [fresh.length && `${fresh.length}件の監視を始めました`, paused.length && `停止中だった${paused.length}件を再開しました`, kept && `${kept}件はすでに監視中です`].filter(Boolean).join("。")
      if (list.length) toast(text, did(() => void undo())); else toast(text)
      onClose()
    } catch (e) { toast(failure(e).message) }
    setBusy(false)
  }
  const bad = targets.some((t) => !isRange(rangeOf(t)))
  return (
    <Dialog open onOpenChange={onClose} title="監視を追加" footer={<><Button onClick={onClose}>キャンセル</Button><Button variant="primary" loading={busy} disabledReason={nicTrouble(nic) ?? (!targets.length ? "宛先を入力してください" : bad ? "赤い宛先を直してください" : set.method === "tcp" && !set.port ? "TCPポートを入力してください" : undefined)} onClick={() => void save()}>監視を始める</Button></>}>
      <div className="flex flex-col gap-4">
        <div><h3 className="pb-1 font-bold">宛先</h3><TargetField plain label="宛先" value={targets} onChange={setTargets} /></div>
        <SettingsFields value={set} onChange={setSet} />
        <p className="text-text-muted">「{nic?.name}」から送ります</p>
      </div>
    </Dialog>
  )
}

/* ---------- 時間軸 ---------- */
function Row({ state, buckets, outages, step, x, width, top, open, onOpen, cursor }: { cursor: number | null; state: WatchState; buckets: Bucket[]; outages: Outage[]; step: number; x: (t: number) => number; width: number; top: number; open: boolean; onOpen: () => void }) {
  const { watch: w } = state, y = (v: number) => ROW - 4 - Math.min(1, v / top) * (ROW - 12)
  // 測っていない時間をまたいで線をつながない
  const parts: Bucket[][] = []
  for (const b of buckets) { if (b.avg === null) continue; const p = parts.at(-1); if (p && b.at - p.at(-1)!.at <= Math.max(step, w.intervalMs) * 2.5) p.push(b); else parts.push([b]) }
  const mid = (b: Bucket) => x(b.at + step / 2)
  const missed = buckets.filter((b) => b.ok < b.sent)
  const span = outages.filter((o) => o.watch === w.id)
  const here = cursor === null ? null : buckets.find((b) => cursor >= b.at && cursor < b.at + step), cut = cursor !== null && span.some((o) => cursor >= o.downAt && cursor < (endOf(o) ?? Infinity))
  return (
    <div style={{ height: ROW }} className={cn("group flex items-stretch border-b border-border", open && "bg-selected")}>
      {/* ui-original: 名前と宛先を2行で出し、行の見出し全体を押して詳細を開くため */}
      <button type="button" style={{ width: LEFT }} data-opened={open || undefined} aria-expanded={open} onClick={onOpen} className="focus-inset flex shrink-0 flex-col justify-center px-4 text-left hover:bg-hover">
        <span className="w-full truncate" title={w.name}>{w.name}</span>
        <span className="text-text-muted">{way(w)}</span>
      </button>
      <svg width={width} height={ROW} role="img" aria-label={`${w.name}の応答時間`} className="shrink-0 overflow-hidden">
        {span.map((o) => <rect key={o.id} x={x(o.downAt)} y={0} width={Math.max(2, x(endOf(o) ?? Date.now()) - x(o.downAt))} height={ROW} className="fill-state-stop"><title>{`通信断 ${when(o.downAt)}（${o.reason}）`}</title></rect>)}
        {parts.map((p) => <path key={`r${p[0].at}`} d={`M${p.map((b) => `${mid(b)} ${y(b.max!)}`).join("L")}L${[...p].reverse().map((b) => `${mid(b)} ${y(b.min!)}`).join("L")}Z`} className="fill-brand opacity-20" />)}
        {parts.map((p) => (p.length > 1 ? <path key={p[0].at} d={`M${p.map((b) => `${mid(b)} ${y(b.avg!)}`).join("L")}`} fill="none" strokeWidth="1.5" className="stroke-brand" /> : <circle key={p[0].at} cx={mid(p[0])} cy={y(p[0].avg!)} r="1.5" className="fill-brand" />))}
        {missed.map((b) => <rect key={b.at} x={x(b.at)} y={ROW - 4} width={Math.max(2, x(b.at + step) - x(b.at))} height={4} className="fill-danger" />)}
      </svg>
      <span style={{ width: RIGHT }} className="flex shrink-0 flex-col items-end justify-center pr-4">
        {cursor !== null ? (cut ? <span className="font-bold text-danger">通信断</span> : !here ? <span className="text-text-muted">記録なし</span> : here.avg === null ? <span className="text-danger">応答なし</span> : <><span className="font-bold">{formatMs(here.avg)} ms</span><span className={here.ok < here.sent ? "text-danger" : "text-text-muted"}>{here.ok < here.sent ? `失敗 ${here.sent - here.ok}回` : `最大 ${formatMs(here.max!)}`}</span></>)
          : state.state === "down" ? <><span className="font-bold text-danger">通信断</span><span className="text-danger">{formatSpan(Date.now() - (state.since ?? Date.now()))}</span></>
          : state.state === "up" && state.last?.rtt != null ? <span className="font-bold">{formatMs(state.last.rtt)} ms</span> : <span className="text-text-muted">{state.state === "up" ? "応答なし" : STATE[state.state]}</span>}
      </span>
    </div>
  )
}

export function MonitorScreen() {
  const { watches, setWatches } = useApp(), toast = useToast(), save = useCsvSave()
  const [tab, setTab] = usePersistentState<"time" | "outages">("monitor-tab", "time")
  const [adding, setAdding] = useState<string[] | null>(null), [openId, setOpen] = useState<number | null>(null), [removing, setRemoving] = useState<Watch | null>(null), [only, setOnly] = useState(false)
  const [clock, setClock] = useState(Date.now), [begin] = useState(() => Date.now() - 90 * DAY)
  useEffect(() => { const t = setInterval(() => setClock(Date.now()), 1000); return () => clearInterval(t) }, [])
  const [home, setHome] = usePersistentState<number>("monitor-span", HOUR), view = useTimeView({ clock, start: begin, initial: home, min: MIN })
  const [box, full] = useWidth<HTMLDivElement>(), width = Math.max(200, full - LEFT - RIGHT), [cursor, setCursor] = useState<number | null>(null)
  useHandoff("monitor", (h) => { setTab("time"); setAdding(h.targets) })

  const step = STEPS.find((s) => (view.span / s) * 3 <= width) ?? STEPS.at(-1)!
  const from = Math.floor(view.from / step) * step, to = Math.ceil(view.to / step) * step
  const ids = watches.map((w) => w.watch.id).join(), [buckets, setBuckets] = useState<{ step: number; list: Record<number, Bucket[]> }>({ step, list: {} })
  useEffect(() => {
    let old = false
    if (ids && tab === "time") void call<Record<number, Bucket[]>>("monitor_buckets", { ids: ids.split(",").map(Number), from, to, step }).then((list) => { if (!old) setBuckets({ step, list }) }, () => {})
    return () => { old = true }
  }, [ids, from, to, step, tab])
  const near = useOutages(from, to + step)

  const down = watches.filter((w) => w.state === "down"), shown = only ? down : watches
  const top = useMemo(() => { const max = Math.max(2000, ...Object.values(buckets.list).flat().map((b) => b.avg ?? 0)); return ticks(0, max, 2).values.at(-1)! }, [buckets])
  const x = linear([view.from, view.to], [0, width])
  const open = watches.find((w) => w.watch.id === openId)
  // 直前の設定を覚え、通知と Ctrl+Z で戻す
  const did = useActs("monitor")
  const write = (list: Watch[]) => call<WatchState[]>("monitor_save", { list }).then((l) => { setWatches(l); return true }, (e) => { toast(failure(e).message); return false })
  const change = async (list: Watch[], message: string) => {
    const old = list.map((w) => watches.find((x) => x.watch.id === w.id)!.watch)
    if (list.length && (await write(list))) toast(message, did(() => void write(old), () => void write(list)))
  }
  /** 「すべて停止」で止めた監視。再開するときは、もともと止めてあったものを動かさない */
  const [halted, setHalted] = usePersistentState<number[]>("monitor-halted", [])
  const toggleAll = () => {
    const on = watches.filter((w) => w.watch.enabled).map((w) => w.watch)
    if (on.length) { setHalted(on.map((w) => w.id)); void change(on.map((w) => ({ ...w, enabled: false })), `${on.length}件の監視を停止しました`); return }
    const mine = watches.filter((w) => halted.includes(w.watch.id)), list = (mine.length ? mine : watches).map((w) => ({ ...w.watch, enabled: true }))
    void change(list, `${list.length}件の監視を再開しました`)
  }
  const running = watches.filter((w) => w.watch.enabled)

  const samples = () => save(`応答時間_${stamp()}.csv`, [["日時", "名前", "宛先", "送信", "応答", "平均(ms)", "最小(ms)", "最大(ms)"], ...watches.flatMap(({ watch: w }) => (buckets.list[w.id] ?? []).map((b) => [when(b.at), w.name, way(w), String(b.sent), String(b.ok), ...[b.avg, b.min, b.max].map((v) => (v === null ? "" : (v / 1000).toFixed(3)))]))])

  // 通信断の一覧
  const [days, setDays] = usePersistentState<"1" | "7" | "30" | "90">("monitor-days", "7"), hour = Math.floor(clock / HOUR)
  const all = useOutages((hour + 1) * HOUR - Number(days) * DAY, (hour + 1) * HOUR)
  const length = (o: Outage) => (endOf(o) ?? clock) - o.downAt
  const columns: Column<Outage>[] = [
    { key: "name", header: "名前", width: 256, main: true, value: (o) => o.name }, { key: "host", header: "IPアドレス", width: 144, value: (o) => o.host },
    { key: "down", header: "通信断", width: 176, value: (o) => o.downAt, text: (o) => when(o.downAt) },
    { key: "up", header: "復旧", width: 176, value: (o) => endOf(o), text: (o) => (o.upAt ? when(o.upAt) : o.stoppedAt ? "監視を停止" : "継続中"), render: (o) => (o.upAt ? when(o.upAt) : o.stoppedAt ? <span className="text-text-muted">監視を停止</span> : <span className="text-danger">継続中</span>) },
    { key: "length", header: "長さ", width: 120, type: "number", value: length, text: (o) => formatSpan(length(o)) }, { key: "reason", header: "理由", width: 240, value: (o) => o.reason },
  ]
  const outageCsv = () => save(`通信断_${stamp()}.csv`, [["名前", "IPアドレス", "通信断", "復旧", "長さ(秒)", "理由"], ...all.list.map((o) => [o.name, o.host, when(o.downAt), o.upAt ? when(o.upAt) : o.stoppedAt ? "監視を停止" : "継続中", (length(o) / 1000).toFixed(0), o.reason])])

  return (
    <Page title="常時監視" tabs={<Tabs label="表示の切り替え" value={tab} onChange={setTab} options={[{ value: "time", label: "応答時間" }, { value: "outages", label: "通信断の記録" }]} />}
      actions={<>
        <Menu align="end" trigger={<IconButton label="CSVで保存" disabled={!watches.length}><Download aria-hidden /></IconButton>} items={[{ label: "表示中の期間の応答時間", onSelect: () => void samples() }, { label: `通信断の記録（${days}日）`, onSelect: () => void outageCsv() }]} />
        <Button disabled={!watches.length} onClick={toggleAll}>{running.length ? <><Pause aria-hidden />すべて停止</> : <><Play aria-hidden />監視を再開</>}</Button>
        <Button variant="primary" onClick={() => setAdding([])}><Plus aria-hidden />監視を追加</Button>
      </>}
      tools={tab === "time" ? <>
        <Segmented label="表示する期間" value={String(SPANS.find(([s]) => Math.abs(view.span - s) < 1000)?.[0] ?? "")} onChange={(v) => { setHome(Number(v)); view.follow(Number(v)) }} options={SPANS.map(([s, label]) => ({ value: String(s), label }))} />
        <Button variant="quiet" disabled={view.following} onClick={() => view.follow()}>現在に戻る</Button>
        {(down.length > 0 || only) && <CountLink tone="danger" className="ml-auto" aria-pressed={only} onClick={() => setOnly(!only)}>{only ? `すべて ${watches.length}件を表示` : `通信断 ${down.length}件`}</CountLink>}
      </> : <Segmented label="期間" value={days} onChange={setDays} options={[{ value: "1", label: "24時間" }, { value: "7", label: "7日" }, { value: "30", label: "30日" }, { value: "90", label: "90日" }]} />}>
      {tab === "time" ? (
        <div ref={box} className="min-w-0 flex-1 overflow-y-auto">
          {!watches.length ? <EmptyMessage>監視を追加すると、応答時間と通信断を記録し続けます</EmptyMessage> : (
            <Timeline view={view} home={home} left={LEFT} right={RIGHT} width={width} cursor={cursor} onCursor={setCursor} corner={`縦軸 0〜${formatInt(top / 1000)} ms`} rightHead={cursor === null ? "現在" : "この時刻"}>
              {shown.map((w) => <Row key={w.watch.id} cursor={cursor} state={w} buckets={buckets.list[w.watch.id] ?? []} step={buckets.step} outages={near.list} x={x} width={width} top={top} open={w.watch.id === openId} onOpen={() => setOpen(w.watch.id === openId ? null : w.watch.id)} />)}
              {!shown.length && <EmptyMessage>通信断はありません</EmptyMessage>}
            </Timeline>
          )}
        </div>
      ) : (
        <Grid id="outages" onOpen={(o) => { const pad = Math.max(2 * MIN, length(o) / 2); view.show(o.downAt - pad, (endOf(o) ?? clock) + pad); setOnly(false); setTab("time") }} label="通信断の記録" columns={columns} rows={all.list} rowKey={(o) => String(o.id)} rowName={(o) => `${o.name} ${when(o.downAt)}`} footer={<span>{formatInt(all.list.length)}件</span>}
          error={all.error ? { message: all.error, onRetry: () => void all.load() } : undefined} empty={<EmptyMessage>この期間に通信断はありません</EmptyMessage>} />
      )}
      {open && tab === "time" && (
        <WatchPane key={open.watch.id} state={open} outages={near.list.filter((o) => o.watch === open.watch.id)} onClose={() => setOpen(null)} onSave={(w) => void change([w], w.enabled === open.watch.enabled ? `「${w.name}」の設定を保存しました` : w.enabled ? `「${w.name}」の監視を再開しました` : `「${w.name}」の監視を停止しました`)} onRemove={() => setRemoving(open.watch)}
          onStep={(d) => { const i = shown.indexOf(open); setOpen(shown[(i + d + shown.length) % shown.length]?.watch.id ?? null) }} />
      )}
      {adding && <AddDialog first={adding} did={did} onClose={() => setAdding(null)} />}
      <Dialog open={!!removing} onOpenChange={() => setRemoving(null)} title="監視を削除" footer={<><Button onClick={() => setRemoving(null)}>キャンセル</Button><Button variant="danger" onClick={() => { void call<WatchState[]>("monitor_remove", { ids: [removing!.id] }).then(setWatches, (e) => toast(failure(e).message)); setOpen(null); setRemoving(null) }}><Trash2 aria-hidden />監視を削除</Button></>}>
        <p>「{removing?.name}」の監視を止め、応答時間の記録を削除します。元に戻せません。</p>
      </Dialog>
    </Page>
  )
}

/** 保存していない設定。別の監視へ移って戻っても、続きから直せる */
const drafts = new Map<number, Watch>()
function WatchPane({ state, outages, onClose, onStep, onSave, onRemove }: { state: WatchState; outages: Outage[]; onClose: () => void; onStep: (d: 1 | -1) => void; onSave: (w: Watch) => void; onRemove: () => void }) {
  const w = state.watch, { nics } = useApp(), [draft, setDraft] = useState(drafts.get(w.id) ?? w)
  // 保存した設定を元に戻したときは、入力欄も合わせる
  const saved = JSON.stringify([w.name, w.method, w.port, w.intervalMs, w.timeoutMs, w.fails]), last = useRef(saved)
  useEffect(() => { if (last.current !== saved) { last.current = saved; setDraft(w) } }, [saved])
  const dirty = (["name", "method", "port", "intervalMs", "timeoutMs", "fails"] as const).some((k) => draft[k] !== w[k])
  useEffect(() => { if (dirty) drafts.set(w.id, draft); else drafts.delete(w.id) }, [dirty, draft])
  return (
    <Inspector title={w.name} onClose={onClose} onStep={onStep}>
      <div className="flex flex-col gap-6 p-4">
        <Switch label="監視する" checked={w.enabled} onChange={(enabled) => onSave({ ...w, enabled })} />
        <Details items={[
          { name: "宛先", value: way(w), copy: w.host }, { name: "状態", value: state.state === "down" ? `通信断（${state.reason ?? "応答なし"}）` : STATE[state.state] },
          ...(state.since ? [{ name: state.state === "down" ? "通信断" : "正常の始まり", value: when(state.since) }] : []), { name: "NIC", value: nics?.find((n) => n.guid === w.nic)?.name ?? "見つかりません" },
        ]} />
        <Section title="設定" actions={<Button disabled={!dirty || !draft.name.trim() || (draft.method === "tcp" && !draft.port)} onClick={() => onSave({ ...w, ...draft, enabled: w.enabled })}>設定を保存</Button>}>
          <Field label="名前">{(p) => <Input {...p} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />}</Field>
          <SettingsFields value={draft} onChange={(s) => setDraft({ ...draft, ...s, port: s.method === "ping" ? 0 : draft.method === "ping" ? 502 : s.port })} />
        </Section>
        <Section title="表示中の期間の通信断">
          {outages.length ? <ul>{outages.map((o) => <li key={o.id} className="flex justify-between gap-2 border-b border-border py-2"><span>{when(o.downAt)}</span><span className={endOf(o) ? "text-text-muted" : "text-danger"}>{endOf(o) ? formatSpan(endOf(o)! - o.downAt) : "継続中"}</span></li>)}</ul> : <p className="text-text-muted">なし</p>}
        </Section>
        <Button className="self-start" onClick={onRemove}><Trash2 aria-hidden />監視を削除</Button>
      </div>
    </Inspector>
  )
}

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { ArrowDownToLine, Circle, Save, Square, X } from "lucide-react"
import { Button, IconButton } from "@ui/button"
import { Switch } from "@ui/choice"
import { Page, Tabs } from "@ui/layout/page"
import { Banner, EmptyMessage } from "@ui/message"
import { Segmented } from "@ui/segmented"
import { TagInput } from "@ui/tag-input"
import { useToast } from "@ui/toast"
import { formatInt, formatTime, formatTimeSec } from "@ui/lib/format"
import { usePersistentState, useShortcut, useSize } from "@ui/lib/hooks"
import { toHalfWidth } from "@ui/lib/input"
import { cn } from "@ui/lib/utils"
import { call, failure, type CaptureStatus, type Filter, type Packet, type PacketDetail } from "../lib/api"
import { formatBytes, isPorts, isRange, nicTrouble, rangeOf } from "../lib/net"
import { nextId } from "../lib/runs"
import { Shared, useApp, useHandoff, useInputs, useShared } from "../lib/store"
import { LedgerPicker, stamp } from "../parts"

export interface Capture { id: number; at: number; nic: string; status: CaptureStatus | null; saved: boolean; /** 取得するときに使った条件。空ならすべて */ only: string }
/** 画面を離れても続ける、取得の一覧 */
export const captures = new Shared<{ list: Capture[]; current: number }>({ list: [], current: 0 })
const patch = (id: number, p: Partial<Capture>) => captures.set({ ...captures.now, list: captures.now.list.map((c) => (c.id === id ? { ...c, ...p } : c)) })
/** 閉じた取得結果を消すまでのタイマー */
const closing = new Map<number, ReturnType<typeof setTimeout>>()
async function poll(id: number) {
  try {
    const status = await call<CaptureStatus>("capture_status", { id })
    patch(id, { status })
    if (status.running) setTimeout(() => void poll(id), 400)
  } catch { /* 閉じた後の問い合わせ */ }
}

const PROTO = [["", "すべて"], ["tcp", "TCP"], ["udp", "UDP"], ["icmp", "ICMP"], ["arp", "ARP"]] as const
const ROW = 28
const clock = (us: number) => { const d = new Date(us / 1000); return `${formatTimeSec(d)}.${String(Math.floor(us % 1_000_000)).padStart(6, "0")}` }
const COLS = "4rem 8.5rem 9rem 9rem 5rem 3.5rem minmax(7rem, 1fr)"

/** 何十万件でも、見えている行だけを読み込む。↑↓ で1件ずつ送る */
function PacketList({ capture, filter, selected, onSelect, follow, setFollow }: { capture: Capture; filter: Filter; selected: number | null; onSelect: (no: number | null) => void; follow: boolean; setFollow: (v: boolean) => void }) {
  const [box, { height }] = useSize<HTMLDivElement>(), [first, setFirst] = useState(0), [page, setPage] = useState<{ total: number; offset: number; rows: Packet[] }>({ total: 0, offset: 0, rows: [] })
  const count = Math.ceil(height / ROW) + 1, packets = capture.status?.packets ?? 0, auto = useRef(false)
  useEffect(() => {
    let old = false
    if (!count) return
    const offset = Math.max(0, (follow ? Math.max(0, page.total - count) : first) - 20), limit = count + 60
    void call<{ total: number; rows: Packet[] }>("capture_page", { id: capture.id, filter, offset, limit }).then((r) => { if (!old) setPage({ ...r, offset }) }, () => {})
    return () => { old = true }
  }, [capture.id, filter, first, count, packets, follow, page.total])
  useEffect(() => { const el = box.current; if (follow && el) { auto.current = true; el.scrollTop = el.scrollHeight } }, [follow, page.total, height])
  // 詳細を開いて一覧が低くなっても、選んだ行を見える位置に保つ
  useEffect(() => {
    const el = box.current, i = page.rows.findIndex((r) => r.no === selected)
    if (!el || i < 0) return
    const y = (page.offset + i) * ROW
    if (y + ROW > el.scrollTop + el.clientHeight) el.scrollTop = y + ROW - el.clientHeight
  }, [height, selected])
  const step = (e: KeyboardEvent) => {
    if (e.key === "Escape" && selected !== null) { e.preventDefault(); onSelect(null); return }
    const d = { ArrowDown: 1, ArrowUp: -1, PageDown: count - 2, PageUp: 2 - count }[e.key]
    if (!d || !page.total) return
    e.preventDefault(); setFollow(false)
    const at = page.rows.findIndex((r) => r.no === selected), to = Math.min(page.rows.length - 1, Math.max(0, at < 0 ? first - page.offset : at + d)), next = page.rows[to]
    if (!next) return
    onSelect(next.no)
    const el = box.current!, y = (page.offset + to) * ROW
    if (y < el.scrollTop) el.scrollTop = y; else if (y + ROW > el.scrollTop + el.clientHeight) el.scrollTop = y + ROW - el.clientHeight
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div style={{ gridTemplateColumns: COLS }} className="grid h-row shrink-0 items-center gap-3 border-b border-border-strong px-4 text-text-muted"><span className="text-right">番号</span><span>時刻</span><span>送信元</span><span>宛先</span><span>種類</span><span className="text-right">バイト</span><span>内容</span></div>
      <div ref={box} data-packets role="grid" aria-label="取得したパケット" aria-rowcount={page.total} tabIndex={0} onKeyDown={step} className="focus-inset min-h-0 flex-1 overflow-y-auto"
        onScroll={(e) => { const el = e.currentTarget; setFirst(Math.floor(el.scrollTop / ROW)); if (auto.current) { auto.current = false; return } if (follow && el.scrollTop + el.clientHeight < el.scrollHeight - ROW) setFollow(false) }}>
        {!page.total && <EmptyMessage>{packets ? "条件に合うパケットがありません" : capture.status?.running ? "パケットを待っています" : "パケットはありませんでした"}</EmptyMessage>}
        <div style={{ height: page.total * ROW }} className="relative">
          {page.rows.map((p, i) => (
            <div key={p.no} role="row" aria-selected={p.no === selected} onClick={() => { setFollow(false); onSelect(p.no) }} style={{ top: (page.offset + i) * ROW, height: ROW, gridTemplateColumns: COLS }} className={cn("absolute inset-x-0 grid cursor-default items-center gap-3 whitespace-nowrap border-b border-border px-4", p.no === selected ? "bg-selected" : "hover:bg-hover")}>
              <span role="gridcell" className="text-right text-text-muted">{formatInt(p.no)}</span><span role="gridcell">{clock(p.at)}</span><span role="gridcell" className="truncate" title={p.src}>{p.src}</span><span role="gridcell" className="truncate" title={p.dst}>{p.dst}</span><span role="gridcell" className="truncate">{p.label}</span><span role="gridcell" className="text-right">{formatInt(p.len)}</span><span role="gridcell" className="truncate" title={p.info}>{p.info}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/** 左に読み解いた項目、右に元のデータ。項目に触れると、対応するバイトに色が付く */
function DetailPane({ id, no, onClose }: { id: number; no: number; onClose: () => void }) {
  const [d, setDetail] = useState<PacketDetail | null>(null), [error, setError] = useState<string | null>(null), [mark, setMark] = useState<{ at: number; len: number } | null>(null)
  useEffect(() => { let old = false; setMark(null); void call<PacketDetail>("capture_detail", { id, no }).then((r) => { if (!old) { setDetail(r); setError(null) } }, (e) => { if (!old) setError(failure(e).message) }); return () => { old = true } }, [id, no])
  const bytes = useMemo(() => d?.hex.match(/../g) ?? [], [d]), on = (i: number) => !!mark && i >= mark.at && i < mark.at + mark.len
  const line = (at: number, len: number) => ({ onPointerEnter: () => setMark({ at, len }) })
  return (
    <section aria-label="パケットの詳細" className="flex h-2/5 shrink-0 flex-col border-t border-border-strong">
      <header className="flex h-row shrink-0 items-center justify-between border-b border-border pl-4 pr-2"><h2 className="font-bold">{formatInt(no)}番</h2><IconButton label="詳細を閉じる" onClick={onClose}><X aria-hidden /></IconButton></header>
      {error ? <p className="p-4 text-danger">{error}</p> : d && (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden">
          <div className="min-w-0 border-border px-4 pb-4 md:flex-1 md:overflow-y-auto md:border-r" onPointerLeave={() => setMark(null)}>
            {d.layers.map((l, i) => (
              <section key={i} className="pt-2">
                <h3 className="font-bold" {...line(l.at, l.len)}>{l.name}<span className="font-normal text-text-muted">　{l.len} バイト</span></h3>
                <dl>{l.fields.map((f, k) => <div key={k} {...line(f.at, f.len)} className={cn("flex gap-4 rounded-mark px-2", mark?.at === f.at && mark.len === f.len && "bg-hover")}><dt className="w-field-sm shrink-0 text-text-muted">{f.name}</dt><dd className="min-w-0 flex-1 break-words">{f.value}</dd></div>)}</dl>
              </section>
            ))}
          </div>
          <samp className="block shrink-0 p-4 md:overflow-y-auto" role="img" aria-label="元のデータ（16進数と文字）">
            {Array.from({ length: Math.ceil(bytes.length / 16) }, (_, r) => {
              const row = bytes.slice(r * 16, r * 16 + 16)
              return (
                <div key={r} className="flex gap-4 whitespace-pre">
                  <span className="text-text-muted">{(r * 16).toString(16).padStart(4, "0")}</span>
                  <span>{Array.from({ length: 16 }, (_, c) => <span key={c} className={cn("px-px", on(r * 16 + c) && "bg-selected font-bold")}>{row[c] ?? "  "}{c === 7 ? "  " : " "}</span>)}</span>
                  <span>{row.map((b, c) => { const n = parseInt(b, 16); return <span key={c} className={cn(on(r * 16 + c) && "bg-selected font-bold")}>{n >= 32 && n < 127 ? String.fromCharCode(n) : "."}</span> })}</span>
                </div>
              )
            })}
            {d.truncated && <p className="pt-2 text-text-muted">長いパケットのため、先頭だけを保存しています</p>}
          </samp>
        </div>
      )}
    </section>
  )
}

export function CaptureScreen() {
  const { nic, info } = useApp(), toast = useToast(), { list, current } = useShared(captures), capture = list.find((c) => c.id === current)
  const [{ hosts, ports, proto }, setForm, did] = useInputs("capture", { hosts: [] as string[], ports: [] as string[], proto: "" as Filter["proto"] })
  const [narrow, setNarrow] = usePersistentState("capture-narrow", false), [filter, setFilter] = useState<Filter>({ hosts: [], ports: [], proto: "" })
  const [selected, setSelected] = useState<number | null>(null), [follow, setFollow] = useState(true), [busy, setBusy] = useState(false), [refused, setRefused] = useState<string | null>(null)
  const good = hosts.every((h) => isRange(rangeOf(h))) && ports.every(isPorts)
  const resolve = async (): Promise<Filter> => ({
    hosts: hosts.length ? await call<string[]>("parse_targets", { text: hosts.map(rangeOf).join("\n") }) : [], ports: ports.length ? await call<number[]>("parse_ports", { text: ports.join("\n") }) : [], proto,
  })
  useEffect(() => { let old = false; if (good) void resolve().then((f) => { if (!old) setFilter(f) }, (e) => toast(failure(e).message)); return () => { old = true } }, [hosts, ports, proto])
  useHandoff("capture", (h) => { setForm({ hosts: h.targets, ports: [], proto: "" }) })
  useEffect(() => setSelected(null), [current])

  const start = async () => {
    setBusy(true); setRefused(null)
    const id = nextId()
    try {
      const status = await call<CaptureStatus>("capture_start", { id, nic: nic!.guid, filter: narrow ? await resolve() : { hosts: [], ports: [], proto: "" }, promiscuous: true })
      captures.set({ current: id, list: [{ id, at: Date.now(), nic: nic!.name, status, saved: false, only: narrow ? [...hosts, ...ports.map((p) => `ポート ${p}`), ...(proto ? [proto.toUpperCase()] : [])].join("、") : "" }, ...captures.now.list] })
      setFollow(true); void poll(id)
    } catch (e) { const f = failure(e); if (f.code === "admin") setRefused(f.message); else toast(f.message) }
    setBusy(false)
  }
  const save = async () => {
    try {
      const done = await call<[string, number] | null>("capture_export", { id: capture!.id, filter, name: `キャプチャ_${stamp(capture!.at)}.pcap` })
      if (done) { if (!filtered) patch(capture!.id, { saved: true }); toast(`${formatInt(done[1])}件を ${done[0]} に保存しました`) }
    } catch (e) { toast(`保存に失敗しました。${failure(e).message}`) }
  }
  const close = (id: number) => {
    const rest = list.filter((c) => c.id !== id), gone = list.find((c) => c.id === id)!
    captures.set({ list: rest, current: current === id ? rest[0]?.id ?? 0 : current })
    // すぐには消さず、1分の間は戻せるようにする
    clearTimeout(closing.get(id))
    closing.set(id, setTimeout(() => { if (!captures.now.list.some((c) => c.id === id)) void call("capture_close", { id }) }, 60_000))
    toast(gone.saved || !gone.status?.packets ? "取得結果を閉じました" : "保存していない取得結果を閉じました", did(() => void call<CaptureStatus>("capture_status", { id }).then(() => { captures.set({ list: [gone, ...captures.now.list], current: id }); void poll(id) }, () => toast("閉じてから1分を過ぎたため、取得結果は戻せません"))))
  }
  const back = () => { setSelected(null); document.querySelector<HTMLElement>("[data-packets]")?.focus() }
  useShortcut("escape", back, { enabled: selected !== null })
  const status = capture?.status, filtered = hosts.length + ports.length > 0 || !!proto
  return (
    <Page title="パケットキャプチャ"
      tabs={list.length > 1 ? <div className="min-w-0 overflow-x-auto"><Tabs label="取得の切り替え" value={String(current)} onChange={(v) => captures.set({ ...captures.now, current: Number(v) })} options={list.map((c) => ({ value: String(c.id), label: `${formatTime(new Date(c.at))} ${c.nic}${c.status?.running ? "（取得中）" : ""}` }))} /></div> : undefined}
      actions={<>
        {capture && !status?.running && <IconButton label={capture.saved || !status?.packets ? "この結果を閉じる" : "保存せずに閉じる"} onClick={() => close(capture.id)}><X aria-hidden /></IconButton>}
        <Button disabled={!status?.packets} onClick={() => void save()}><Save aria-hidden />{filtered ? "表示中をPCAPで保存" : "PCAPで保存"}</Button>
        <Button variant={status?.running ? "primary" : "default"} disabled={!status?.running} onClick={() => void call("capture_stop", { id: capture!.id }).then(() => poll(capture!.id))}><Square aria-hidden />停止</Button>
        <Button variant={status?.running ? "default" : "primary"} loading={busy} disabledReason={nicTrouble(nic) ?? (good ? undefined : "赤い条件を直してください")} onClick={() => void start()}><Circle aria-hidden />取得を開始</Button>
      </>}
      tools={<>
        <div className="flex w-full items-start gap-2"><span className="flex h-control items-center whitespace-nowrap text-text-muted">IPアドレス</span><TagInput aria-label="絞り込むIPアドレス" value={hosts} onChange={(v) => setForm({ hosts: v })} clean={(s) => toHalfWidth(s).replace(/\s+/g, " ")} check={(t) => isRange(rangeOf(t))} /><LedgerPicker value={hosts} onChange={(v) => setForm({ hosts: v })} /></div>
        <div className="flex min-w-field-md flex-1 items-start gap-2"><span className="flex h-control items-center whitespace-nowrap text-text-muted">ポート</span><TagInput aria-label="絞り込むポート" value={ports} onChange={(v) => setForm({ ports: v })} clean={toHalfWidth} check={isPorts} /></div>
        <Segmented label="種類" value={proto || "all"} onChange={(v) => setForm({ proto: v === "all" ? "" : (v as Filter["proto"]) })} options={PROTO.map(([v, label]) => ({ value: v || "all", label }))} />
        <Switch label="次の取得を、この条件だけにする" checked={narrow} onChange={setNarrow} />
      </>}>
      <div className="flex min-w-0 flex-1 flex-col">
        {refused && <Banner tone="danger" action={<Button onClick={() => void call("restart_as_admin").catch((e) => toast(failure(e).message))}>管理者として再起動</Button>}>{refused}</Banner>}
        {info && !info.npcap && !refused && <Banner>Npcap がないため、IPv4 の通信だけを取得します。ARP や PLC の独自の通信も調べるには Npcap を入れてください</Banner>}
        {status?.ended && <Banner tone="warning">{status.ended}</Banner>}
        {capture ? <PacketList key={capture.id} capture={capture} filter={filter} selected={selected} onSelect={setSelected} follow={follow && !!status?.running} setFollow={setFollow} /> : <div className="flex-1"><EmptyMessage>{nic ? `「${nic.name}」を通る通信を取得します` : "NICを選択してください"}</EmptyMessage></div>}
        {capture && selected !== null && <DetailPane id={capture.id} no={selected} onClose={back} />}
        {capture && status && (
          <footer className="flex h-row shrink-0 items-center gap-6 border-t border-border px-4 text-text-muted">
            <span>{status.running ? "取得中" : "停止"}</span><span>{formatInt(status.packets)}件</span><span>{formatBytes(status.bytes)}</span><span className={status.dropped ? "text-warning" : ""}>取りこぼし {formatInt(status.dropped)}件</span>{capture.only && <span className="min-w-0 truncate text-warning" title={capture.only}>{capture.only} だけを取得</span>}<span>{status.engine === "npcap" ? "Npcap" : "Windows標準"}</span>
            {status.running && !follow && <Button variant="quiet" className="ml-auto" onClick={() => setFollow(true)}><ArrowDownToLine aria-hidden />最新に戻る</Button>}
          </footer>
        )}
      </div>
    </Page>
  )
}

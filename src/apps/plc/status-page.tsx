import { ChevronRight, RefreshCw } from "lucide-react"
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { AndonKind } from "@ui/andon/andon"
import { SIGNAL_HEIGHT, SignalChart } from "@ui/chart/signal"
import { Timeline, useTimeView, type TimeView } from "@ui/chart/timeline"
import { useActions } from "@ui/layout/commands"
import { Page, Tabs } from "@ui/layout/page"
import { Button, buttonVariants, DrawnCheck, HoldButton, IconButton } from "@ui/button"
import { CountLink, FilterBar, useFilter, type FilterDef } from "@ui/filter"
import { Grid, type Column } from "@ui/grid"
import { HistoryButtons } from "@ui/history"
import { Input } from "@ui/input"
import { EmptyMessage } from "@ui/message"
import { Popover } from "@ui/popover"
import { Segmented } from "@ui/segmented"
import { useToast } from "@ui/toast"
import { formatFixed, formatTime } from "@ui/lib/format"
import { useHistory, usePersistentState, useRoute, useWidth } from "@ui/lib/hooks"
import { linear } from "@ui/lib/scale"
import { cn } from "@ui/lib/utils"
import { initialMachines, reading, useClock, type Machine, type TagDef } from "./data"
import { DAY_START, HOUR, notes as savedNotes, reasons, spanAt, spanKey, uptime, useSpans, type Note, type Notes, type Span } from "./events"
import { andonWord, setSignal, useSignals } from "./live"

const face: Record<AndonKind, string> = { run: "bg-state-run", stop: "bg-state-stop text-on-stop", call: "bg-state-call text-on-call", setup: "ticks bg-state-setup", off: "bg-state-off", lost: "hatch" }
const order: AndonKind[] = ["stop", "call", "setup", "lost", "run", "off"]
const LEFT = 320, RIGHT = 96
const none: Note = { reason: "", memo: "" }

const minutes = (ms: number) => Math.max(0, Math.floor(ms / 60_000))
const duration = (ms: number) => { const m = minutes(ms); return m < 60 ? `${m}分` : `${Math.floor(m / 60)}時間${m % 60 ? `${m % 60}分` : ""}` }
const textWidth = (s: string) => [...s].reduce((w, c) => w + (c.charCodeAt(0) < 256 ? 8.5 : 14), 0)

export function PlcStatusPage() {
  const clock = useClock()
  const spans = useSpans()
  const [tab, setTab] = usePersistentState<"axis" | "log">("plc-tab", "axis")
  const notes = useHistory<Notes>(() => savedNotes, { keep: "plc-notes" })
  const setNote = useCallback((key: string, patch: Partial<Note>, tag?: string) => notes.set((n) => ({ ...n, [key]: { ...none, ...n[key], ...patch } }), tag), [notes.set])
  const tabs = <Tabs label="表示" value={tab} onChange={setTab} options={[{ value: "axis", label: "時間軸" }, { value: "log", label: "停止の記録" }]} />
  useActions([
    { id: "plc-axis", name: "時間軸で見る", run: () => setTab("axis") },
    { id: "plc-log", name: "停止の記録を見る", run: () => setTab("log") },
  ])
  const common = { clock, spans, notes, setNote, tabs }
  return tab === "axis" ? <Axis {...common} /> : <Log {...common} />
}
interface Shared { clock: number; spans: Record<string, Span[]>; notes: ReturnType<typeof useHistory<Notes>>; setNote: (key: string, patch: Partial<Note>, tag?: string) => void; tabs: React.ReactNode }

/* ---------- 時間軸 ---------- */
function Axis({ clock, spans, notes, setNote, tabs }: Shared) {
  const signals = useSignals()
  const toast = useToast()
  const [, target] = useRoute()
  const [ref, full] = useWidth<HTMLDivElement>()
  const width = Math.max(200, full - LEFT - RIGHT)
  const view = useTimeView({ clock, start: DAY_START, initial: 8 * HOUR, min: 5 * 60_000 })
  const [cursor, setCursor] = useState<number | null>(null)
  const [opened, setOpened] = usePersistentState<string[]>("plc-open", ["o1"])
  const [picked, setPicked] = useState<string | null>(null)
  const [trying, setTrying] = useState<string | null>(null)
  const defs = useMemo<FilterDef<Machine>[]>(() => [
    { key: "state", name: "状態", value: (m) => andonWord[signals[m.id].kind], order: order.map((k) => andonWord[k]) },
    { key: "process", name: "工程", value: (m) => m.process, order: ["プレス", "洗浄", "乾燥", "圧縮空気"] },
  ], [signals])
  const { filters, setFilters, shown } = useFilter("plc", defs, initialMachines)
  const toggle = (id: string) => setOpened((o) => (o.includes(id) ? o.filter((x) => x !== id) : [...o, id]))

  useEffect(() => {
    if (!target || !initialMachines.some((m) => m.id === target)) return
    setFilters({})
    setOpened((o) => (o.includes(target) ? o : [...o, target]))
    requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById(`machine-${target}`)?.scrollIntoView({ block: "center" })))
  }, [target])

  const reconnect = (m: Machine) => {
    setTrying(m.id)
    setTimeout(() => { setTrying(null); setSignal(m.id, { kind: "run", since: Date.now(), handled: false }); toast(`${m.name}の通信が戻りました`) }, 1200)
  }
  const near = (d: number) => (e: React.KeyboardEvent) => {
    const rows = [...document.querySelectorAll<HTMLElement>("[data-machine]")]
    rows[rows.indexOf(e.currentTarget as HTMLElement) + d]?.focus()
  }
  useActions([
    { id: "axis-now", name: "現在に戻る", keys: "0", run: () => view.follow(8 * HOUR) },
    { id: "axis-open", name: "すべての測定値を開く", run: () => setOpened(initialMachines.map((m) => m.id)) },
    { id: "axis-close", name: "すべての測定値を閉じる", run: () => setOpened([]) },
    ...initialMachines.filter((m) => signals[m.id].kind !== "run" && signals[m.id].kind !== "off").map((m) => ({ id: `span-${m.id}`, name: `${m.name}の${andonWord[signals[m.id].kind]}を開く`, run: () => { setFilters({}); view.follow(); setPicked(spanKey(spans[m.id].at(-1)!)) } })),
    ...initialMachines.filter((m) => signals[m.id].kind === "lost").map((m) => ({ id: `re-${m.id}`, name: `${m.name}を再接続`, run: () => reconnect(m) })),
  ])
  const spanName = [1, 8, 24].find((h) => Math.abs(view.span - h * HOUR) < 60_000)

  return (
    <Page
      title="稼働状況" tabs={tabs}
      actions={
        <>
          {/* 出入りするボタンは左端に置き、ほかのボタンを動かさない */}
          {!view.following && <Button onClick={() => view.follow()}>現在に戻る</Button>}
          <HistoryButtons history={notes} />
          <Segmented label="表示する時間" value={String(spanName ?? "")} onChange={(h) => view.follow(Math.min(Number(h) * HOUR, clock - DAY_START))} options={[1, 8, 24].map((h) => ({ value: String(h), label: `${h}時間` }))} />
        </>
      }
      tools={
        <>
          <FilterBar defs={defs} rows={initialMachines} filters={filters} onChange={setFilters} />
          <div className="ml-auto flex flex-wrap">
            {order.map((k) => {
              const word = andonWord[k], on = !!filters.state?.includes(word), n = initialMachines.filter((m) => (cursor === null ? signals[m.id].kind : spanAt(spans[m.id], cursor)?.kind) === k).length
              return (
                // ui-original: 帯の色の凡例を兼ねる。色と名前と台数を1つにし、凡例を別に置かない
                <button key={k} type="button" aria-pressed={on} onClick={() => setFilters({ ...filters, state: on ? filters.state.filter((v) => v !== word) : [...(filters.state ?? []), word] })} className={cn("press flex h-control items-center gap-2 whitespace-nowrap rounded-control px-2 hover:bg-hover", on && "bg-hover", !n && "text-text-muted")}>
                  <span aria-hidden className={cn("size-3 rounded-mark border border-border-strong", face[k])} />{word}<span style={{ minWidth: "1.5em" }} className={cn("text-right", n && "font-bold")}>{n}</span>
                </button>
              )
            })}
          </div>
        </>
      }
    >
      <div className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
        <div ref={ref}>
          <Timeline view={view} home={8 * HOUR} left={LEFT} right={RIGHT} width={width} cursor={cursor} onCursor={setCursor} corner={<span className="flex w-full justify-between pl-6"><span>設備</span><span className={cn(cursor !== null && "font-bold text-text")}>{cursor === null ? "現在" : formatTime(new Date(cursor))}</span></span>} rightHead="稼働率">
            {shown.map((m) => {
              const list = spans[m.id], open = opened.includes(m.id), now = spanAt(list, cursor ?? clock), up = uptime(list, view.from, view.to)
              return (
                <div key={m.id} id={`machine-${m.id}`} className="border-b border-border">
                  <div className="flex h-row">
                    <div style={{ width: LEFT }} className="group/name relative flex shrink-0 items-center border-r border-border transition-colors hover:bg-hover">
                      {/* ui-original: 時間軸の行の見出し。押すと測定値が開き、矢印キーで行と時間を動かす */}
                      <button
                        type="button" data-machine aria-expanded={open} onClick={() => toggle(m.id)}
                        onKeyDown={(e) => { const d = { ArrowDown: 1, ArrowUp: -1 }[e.key]; if (d) { e.preventDefault(); near(d)(e) } if (e.key === "ArrowLeft" || e.key === "ArrowRight") view.pan((e.key === "ArrowLeft" ? -0.1 : 0.1) * view.span) }}
                        className="focus-inset flex h-full min-w-0 flex-1 items-center gap-2 pl-4 pr-2 text-left"
                      >
                        <ChevronRight className={cn("size-4 shrink-0 text-text-muted transition-transform", open && "rotate-90")} aria-hidden />
                        <span className="truncate" title={m.name}>{m.name}</span>
                      </button>
                      {signals[m.id].kind === "lost" && cursor === null && <IconButton label="再接続" loading={trying === m.id} onClick={() => reconnect(m)}><RefreshCw aria-hidden /></IconButton>}
                      <span className={cn("flex shrink-0 items-center gap-2 whitespace-nowrap pr-3", now && (now.kind === "run" || now.kind === "off") && "text-text-muted")}>
                        {now ? <>{andonWord[now.kind]}{now.kind !== "run" && now.kind !== "off" && ` ${duration((now.to ?? clock) - now.from)}`}</> : "−"}
                      </span>
                    </div>
                    <Strip list={list} from={view.from} to={view.to} width={width} clock={list.at(-1)!.kind === "run" ? 0 : minutes(clock) * 60_000} notes={notes.value} setNote={setNote} picked={picked?.startsWith(`${m.id}-`) ? picked : null} onPick={setPicked} handled={signals[m.id].handled} />
                    <div style={{ width: RIGHT }} className="flex shrink-0 items-center justify-end pr-4">{up === null ? "−" : `${formatFixed(up, 0)}%`}</div>
                  </div>
                  {open && m.tags.map((tag) => <SignalRow key={tag.device} m={m} tag={tag} list={list} view={view} width={width} t={cursor ?? clock} />)}
                </div>
              )
            })}
          </Timeline>
          {shown.length === 0 && <EmptyMessage action={<Button onClick={() => setFilters({})}>絞り込みを解除</Button>}>条件に合う設備がありません</EmptyMessage>}
        </div>
      </div>
    </Page>
  )
}

/** 1台分の状態の帯。文字は、収まるときだけ帯の中に書く */
const Strip = memo(function Strip({ list, from, to, width, clock, notes, setNote, picked, onPick, handled }: { list: Span[]; from: number; to: number; width: number; clock: number; notes: Notes; setNote: Shared["setNote"]; picked: string | null; onPick: (k: string | null) => void; handled: boolean }) {
  const x = linear([from, to], [0, width])
  const memo = useRef("") // 開いた時のメモ。Esc で戻す
  const open = (key: string) => (o: boolean) => { if (o) memo.current = notes[key]?.memo ?? ""; onPick(o ? key : null) }
  return (
    <div style={{ width }} className="relative shrink-0 overflow-hidden">
      {list.map((s) => {
        const a = Math.max(0, x(s.from)), b = Math.min(width, s.to === null ? width : x(s.to))
        if (b <= 0 || a >= width) return null
        const key = spanKey(s), quiet = s.kind === "run" || s.kind === "off"
        const label = `${andonWord[s.kind]} ${duration((s.to ?? (clock || to)) - s.from)}`, reason = notes[key]?.reason
        const texts = [reason && `${label} ${reason}`, label, andonWord[s.kind]].filter(Boolean) as string[]
        const shown = texts.find((v) => textWidth(v) + 16 < b - a)
        const box = { left: a, width: Math.max(1, b - a - (s.to === null ? 0 : 1)) }
        const look = cn("absolute inset-y-2 flex items-center overflow-hidden whitespace-nowrap rounded-mark", face[s.kind])
        if (quiet) return <span key={key} aria-hidden style={box} className={cn(look, "text-text-muted")} />
        return (
          <Popover
            key={key} open={picked === key} onOpenChange={open(key)} onCancel={() => { if ((notes[key]?.memo ?? "") !== memo.current) setNote(key, { memo: memo.current }, `memo-${s.from}`) }}
            trigger={
              // ui-original: 停止の帯そのものを押して理由を付ける。幅が時間の長さを表す。続いている帯には Tab で移れる
              <button type="button" tabIndex={s.to === null ? 0 : -1} aria-label={`${formatTime(new Date(s.from))} ${label} ${reason || "理由は未入力"}`} style={box} className={cn(look, "focus-inset inset-y-1 hover:outline-2 hover:outline-text", picked === key && "z-cell outline-2 outline-text")}>
                {shown && <span className={cn("px-2", s.kind === "lost" ? "bg-surface" : s.kind === "setup" && "bg-state-setup")}>{shown}</span>}
              </button>
            }
          >
            <SpanCard s={s} label={label} note={notes[key] ?? none} setNote={(p, tag) => setNote(key, p, tag)} onDone={() => onPick(null)} handled={handled} />
          </Popover>
        )
      })}
    </div>
  )
})

/** 帯を押すと開く。その場で理由を選べば記録が終わる */
function SpanCard({ s, label, note, setNote, onDone, handled }: { s: Span; label: string; note: Note; setNote: (p: Partial<Note>, tag?: string) => void; onDone: () => void; handled: boolean }) {
  // 運転に戻すと帯は終わるが、結果を見せる間はボタンを残す
  const [settling, setSettling] = useState(false)
  // 押した直後の1秒は次の押下を受け付けず、続けて2度押しても取り消しにならないようにする。フォーカスは残す
  const [resting, setResting] = useState(false)
  useEffect(() => { if (!resting) return; const id = setTimeout(() => setResting(false), 1000); return () => clearTimeout(id) }, [resting])
  const calling = s.kind === "stop" || s.kind === "call"
  return (
    <div className="w-pane">
      <div className="flex items-center justify-between gap-2 border-b border-border py-2 pl-4 pr-3">
        <span className="font-bold">{label}</span>
        <span className="text-text-muted">{formatTime(new Date(s.from))}〜{s.to && formatTime(new Date(s.to))}</span>
      </div>
      <div role="group" aria-label="理由" className="grid grid-cols-2 gap-px p-2">
        {reasons.map((r) => (
          // ui-original: 1回押すと記録が終わって閉じ、もう一度押すと外れる。1つを選び続ける ChoiceList とは動きが違う
          <button key={r} type="button" aria-pressed={note.reason === r} onClick={() => { setNote({ reason: note.reason === r ? "" : r }); if (note.reason !== r) onDone() }} className="flex h-control items-center justify-between gap-2 whitespace-nowrap rounded-control px-2 text-left transition-colors hover:bg-hover">
            {r}{note.reason === r && <DrawnCheck className="shrink-0" />}
          </button>
        ))}
      </div>
      <div className="border-t border-border p-2">
        <Input aria-label="メモ" placeholder="メモ" value={note.memo} onChange={(e) => setNote({ memo: e.target.value }, `memo-${s.from}`)} />
      </div>
      {(settling || (s.to === null && s.kind !== "lost")) && (
        <div className="flex justify-end gap-2 border-t border-border p-2">
          {calling && !settling && <Button onClick={() => { if (resting) return; setSignal(s.machine, { handled: !handled }); setResting(true) }}>{handled ? "対応を取り消す" : "対応を開始"}</Button>}
          {/* 現場の表示も消えるので、呼び出しの画面と同じ長押しにする */}
          <HoldButton onConfirm={() => { setSettling(true); setSignal(s.machine, { kind: "run", since: Date.now(), handled: false }) }} onSettled={onDone} done="運転に戻しました" className={buttonVariants()}>長押しで運転に戻す</HoldButton>
        </div>
      )}
    </div>
  )
}

function SignalRow({ m, tag, list, view, width, t }: { m: Machine; tag: TagDef; list: Span[]; view: TimeView; width: number; t: number }) {
  const sample = useCallback((ms: number) => reading(m, tag, spanAt(list, ms)?.kind, ms), [m, tag, list])
  const v = sample(t), out = v !== null && ((tag.high !== null && v > tag.high) || (tag.low !== null && v < tag.low))
  return (
    <div style={{ height: SIGNAL_HEIGHT }} className="flex border-t border-border">
      <div style={{ width: LEFT }} className="flex shrink-0 items-center justify-between gap-4 border-r border-border pl-12 pr-3">
        <span className="min-w-0">{tag.name}</span>
        <span className={cn("shrink-0 whitespace-nowrap", out && "font-bold text-danger")}><span className="text-heading">{v === null ? "−" : formatFixed(v, tag.digits)}</span> <span className={cn(!out && "text-text-muted")}>{tag.unit}</span></span>
      </div>
      <SignalChart from={view.from} to={view.to} width={width} labels={RIGHT} sample={sample} low={tag.low} high={tag.high} name={tag.name} />
    </div>
  )
}

/* ---------- 停止の記録 ---------- */
interface Row { key: string; machine: Machine; kind: string; from: number; to: number | null; minutes: number; reason: string; memo: string }
function Log({ clock, spans, notes, tabs }: Shared) {
  const minute = minutes(clock)
  const rows = useMemo<Row[]>(() => initialMachines.flatMap((m) => spans[m.id].filter((s) => s.kind !== "run" && s.kind !== "off" && s.from >= DAY_START).map((s) => {
    const key = spanKey(s)
    return { key, machine: m, kind: andonWord[s.kind], from: s.from, to: s.to, minutes: minutes((s.to ?? minute * 60_000) - s.from), ...none, ...notes.value[key] }
  })).sort((a, b) => b.from - a.from), [spans, notes.value, minute])
  const defs = useMemo<FilterDef<Row>[]>(() => [
    { key: "kind", name: "状態", value: (r) => r.kind, order: order.map((k) => andonWord[k]) },
    { key: "machine", name: "設備", value: (r) => r.machine.name },
    { key: "reason", name: "理由", value: (r) => r.reason || "未入力", order: ["未入力", ...reasons] },
  ], [])
  const { filters, setFilters, shown } = useFilter("plc-log", defs, rows)
  const columns = useMemo<Column<Row>[]>(() => [
    { key: "from", header: "開始", width: 88, value: (r) => r.from, text: (r) => formatTime(new Date(r.from)) },
    { key: "to", header: "終了", width: 88, value: (r) => r.to, text: (r) => (r.to ? formatTime(new Date(r.to)) : "継続中") },
    { key: "minutes", header: "時間", unit: "分", width: 88, type: "number", value: (r) => r.minutes },
    { key: "kind", header: "状態", width: 104, value: (r) => r.kind, render: (r) => <><span aria-hidden className={cn("size-3 shrink-0 rounded-mark border border-border-strong", face[order.find((k) => andonWord[k] === r.kind)!])} />{r.kind}</> },
    { key: "machine", header: "設備", width: 336, value: (r) => r.machine.name },
    { key: "reason", header: "理由", width: 144, type: "select", options: ["", ...reasons], editable: true, value: (r) => r.reason, render: (r) => (r.reason ? r.reason : <span className="text-warning">未入力</span>) },
    { key: "memo", header: "メモ", width: 360, editable: true, value: (r) => r.memo },
  ], [])
  const total = shown.reduce((a, r) => a + r.minutes, 0), empty = shown.filter((r) => !r.reason).length
  return (
    <Page
      title="稼働状況" tabs={tabs} actions={<HistoryButtons history={notes} />}
      tools={<><FilterBar defs={defs} rows={rows} filters={filters} onChange={setFilters} /><span className="ml-auto pr-1 text-text-muted">直近24時間</span></>}
    >
      <Grid
        id="plc-log" label="停止の記録" columns={columns} rows={shown} rowKey={(r) => r.key} rowName={(r) => `${r.machine.name} ${formatTime(new Date(r.from))}`}
        onPatch={(ps) => notes.set((n) => { const next = { ...n }; for (const p of ps) next[p.row] = { ...none, ...next[p.row], [p.key]: p.value ?? "" }; return next })}
        footer={<><span>{shown.length}件</span><span>合計 <b>{duration(total * 60_000)}</b></span>{empty > 0 && <CountLink tone="warning" onClick={() => setFilters({ ...filters, reason: ["未入力"] })}>理由が未入力 {empty}件</CountLink>}</>}
        empty={<EmptyMessage action={<Button onClick={() => setFilters({})}>絞り込みを解除</Button>}>条件に合う記録がありません</EmptyMessage>}
      />
    </Page>
  )
}

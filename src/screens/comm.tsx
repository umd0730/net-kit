import { useEffect, useRef, useState } from "react"
import { Download, Plug, Send, Unplug, X } from "lucide-react"
import { Button, IconButton } from "@ui/button"
import { Field } from "@ui/field"
import { Input, Textarea } from "@ui/input"
import { Page, Tabs } from "@ui/layout/page"
import { EmptyMessage } from "@ui/message"
import { Segmented } from "@ui/segmented"
import { Select } from "@ui/select"
import { useToast } from "@ui/toast"
import { formatDate, formatInt, formatTimeSec } from "@ui/lib/format"
import { usePersistentState } from "@ui/lib/hooks"
import { isComposing, toHalfWidth } from "@ui/lib/input"
import { cn } from "@ui/lib/utils"
import { call, failure, listen, type CommEvent, type CommSpec } from "../lib/api"
import { decode, encodeHex, encodeText, spaced, type Encoding } from "../lib/bytes"
import { isIp, nicTrouble, rangeOf } from "../lib/net"
import { nextId } from "../lib/runs"
import { Shared, useActs, useApp, useHandoff, useShared } from "../lib/store"
import { LedgerPicker, PortInput, stamp, useCsvSave } from "../parts"

type Mode = CommSpec["mode"]
interface Entry { key: number; at: number; peer: string; kind: "sent" | "got" | "note" | "bad"; hex: string; text: string }
export interface Session { id: number; name: string; mode: Mode; state: "opening" | "open" | "closed"; peers: string[]; log: Entry[]; total: number }
/** 画面を離れても続ける、通信の一覧 */
export const sessions = new Shared<{ list: Session[]; current: number }>({ list: [], current: 0 })
const KEEP = 2000
let key = 0
const note = (at: number, kind: "note" | "bad", text: string, peer = ""): Entry => ({ key: ++key, at, peer, kind, hex: "", text })
function take(e: CommEvent) {
  sessions.set({ ...sessions.now, list: sessions.now.list.map((s) => {
    if (s.id !== e.id) return s
    const push = (x: Entry, p: Partial<Session> = {}) => ({ ...s, ...p, log: [...s.log.slice(1 - KEEP), x], total: s.total + 1 })
    switch (e.kind) {
      case "opened": return push(note(e.at, "note", s.mode === "client" ? `${e.local} から接続しました` : `${e.local} で待っています`), { state: "open" })
      case "joined": return s.mode === "client" ? { ...s, state: "open", peers: [e.peer] } : { ...push(note(e.at, "note", `${e.peer} がつながりました`, e.peer)), state: "open", peers: [...s.peers, e.peer] }
      case "left": return { ...push(note(e.at, e.message ? "bad" : "note", e.message ?? `${e.peer} が接続を切りました`, e.peer)), peers: s.peers.filter((p) => p !== e.peer) }
      case "data": return push({ key: ++key, at: e.at, peer: e.peer, kind: e.sent ? "sent" : "got", hex: e.hex, text: "" }, s.mode === "udp" && !s.peers.includes(e.peer) ? { peers: [...s.peers, e.peer] } : {})
      case "failed": return push(note(e.at, "bad", e.message))
      case "closed": return push(note(e.at, e.message ? "bad" : "note", e.message ?? "通信を終えました"), { state: "closed", peers: [] })
    }
  }) })
}
let hearing = false

const MODES: { value: Mode; label: string }[] = [{ value: "client", label: "TCP接続" }, { value: "server", label: "TCP待受" }, { value: "udp", label: "UDP" }]
const TAILS = [["", "なし"], ["0d", "CR"], ["0a", "LF"], ["0d0a", "CR LF"], ["03", "ETX"]] as const
const ALL = "all"
const clock = (t: number) => `${formatTimeSec(new Date(t))}.${String(Math.floor(t) % 1000).padStart(3, "0")}`

export function CommScreen() {
  const { nic, byIp } = useApp(), toast = useToast(), did = useActs("comm"), save = useCsvSave(), { list, current } = useShared(sessions), session = list.find((s) => s.id === current)
  const [form, setForm] = usePersistentState("comm-form", { mode: "client" as Mode, host: "", port: 5000, localPort: 0 }), [tried, setTried] = useState(false)
  const [view, setView] = usePersistentState<"text" | "hex">("comm-view", "text"), [enc, setEnc] = usePersistentState<Encoding>("comm-encoding", "shift_jis")
  const [kind, setKind] = usePersistentState<"text" | "hex">("comm-kind", "text"), [text, setText] = usePersistentState("comm-text", ""), [tail, setTail] = usePersistentState("comm-tail", "0d0a"), [peer, setPeer] = useState(ALL)
  useEffect(() => { if (!hearing) { hearing = true; listen<CommEvent>("comm", take) } }, [])
  useHandoff("comm", (h) => setForm({ ...form, mode: form.mode === "server" ? "client" : form.mode, host: rangeOf(h.targets[0] ?? "") }))
  const log = useRef<HTMLDivElement>(null), stick = useRef(true)
  useEffect(() => { const el = log.current; if (el && stick.current) el.scrollTop = el.scrollHeight }, [session?.log, view])
  useEffect(() => { if (peer !== ALL && !session?.peers.includes(peer)) setPeer(ALL) }, [session?.peers, peer])

  const needHost = form.mode === "client", hostError = needHost && !form.host ? "相手のIPアドレスを入力してください" : form.host && !isIp(form.host) ? "192.168.0.10 の形で入力してください" : undefined
  const portError = form.mode === "server" && !form.localPort ? "待ち受けるポートを入力してください" : undefined
  const open = async () => {
    setTried(true)
    if (hostError || portError || (form.mode !== "server" && form.host && !form.port)) return
    const id = nextId(), host = form.mode === "server" ? null : form.host || null
    const name = form.mode === "server" ? `待ち受け ${form.localPort}` : host ? `${byIp.get(host)?.name ?? host}:${form.port}` : `UDP ${form.localPort || ""}`
    sessions.set({ current: id, list: [{ id, name, mode: form.mode, state: "opening", peers: form.mode === "udp" && host ? [`${host}:${form.port}`] : [], log: [], total: 0 }, ...sessions.now.list] })
    try { await call("comm_open", { id, spec: { mode: form.mode, nic: nic!.guid, host, port: form.port, localPort: form.mode === "client" ? 0 : form.localPort } satisfies CommSpec }) }
    catch (e) { take({ kind: "closed", id, at: Date.now(), message: failure(e).message }) }
  }
  const close = (id: number) => {
    const rest = list.filter((s) => s.id !== id), gone = list.find((s) => s.id === id)!
    sessions.set({ list: rest, current: current === id ? rest[0]?.id ?? 0 : current })
    toast(`「${gone.name}」の記録を閉じました`, did(() => sessions.set({ list: [gone, ...sessions.now.list], current: id })))
  }

  const read = kind === "hex" ? encodeHex(text) : encodeText(text, enc), hex = "hex" in read && read.hex ? read.hex + tail : "", bad = "error" in read ? read.error : undefined
  const send = async () => {
    if (!session || !hex || bad) return
    const to = peer === ALL ? (session.mode === "udp" ? session.peers : session.peers.length > 1 ? session.peers : [session.peers[0] ?? ""]) : [peer]
    stick.current = true
    for (const p of to) try { await call("comm_send", { id: session.id, peer: p, hex }) } catch (e) { take({ kind: "failed", id: session.id, at: Date.now(), message: `送信に失敗しました。${failure(e).message}` }) }
  }
  const why = session?.state !== "open" ? "先に接続してください" : !session.peers.length ? "相手がまだいません" : bad ?? (hex ? undefined : "送るデータを入力してください")
  const csv = () => save(`通信テスト_${stamp()}.csv`, [["日時", "向き", "相手", "文字", "16進数"], ...session!.log.map((e) => [`${formatDate(new Date(e.at))} ${clock(e.at)}`, { sent: "送信", got: "受信", note: "", bad: "" }[e.kind], e.peer, e.hex ? decode(e.hex, enc) : e.text, spaced(e.hex)])])
  /** 相手が1台だけなら、行ごとに相手を出さない */
  const many = new Set(session?.log.map((e) => e.peer.split(":")[0]).filter(Boolean)).size > 1
  const busy = session && session.state !== "closed"
  return (
    <Page title="通信テスト"
      tabs={list.length > 1 ? <div className="min-w-0 overflow-x-auto"><Tabs label="通信の切り替え" value={String(current)} onChange={(v) => sessions.set({ ...sessions.now, current: Number(v) })} options={list.map((s) => ({ value: String(s.id), label: `${s.name}${s.state === "closed" ? "（終了）" : ""}` }))} /></div> : undefined}
      actions={<><IconButton label="送受信の記録をCSVで保存" disabled={!session?.log.length} onClick={() => void csv()}><Download aria-hidden /></IconButton>{session?.state === "closed" && <IconButton label="この記録を閉じる" onClick={() => close(session.id)}><X aria-hidden /></IconButton>}</>}>
      <div className="flex w-pane shrink-0 flex-col overflow-y-auto border-r border-border p-4">
        <Field label="方法">{() => <Segmented label="方法" className="w-full" value={form.mode} onChange={(mode) => setForm({ ...form, mode })} options={MODES.map((m) => ({ value: m.value, label: m.label }))} />}</Field>
        {form.mode !== "server" && <>
          <Field label={needHost ? "相手のIPアドレス" : "相手のIPアドレス（受信だけなら空欄）"} error={tried ? hostError : undefined}>{(p) => <span className="flex w-full gap-2"><Input {...p} value={form.host} onChange={(e) => setForm({ ...form, host: toHalfWidth(e.target.value) })} /><LedgerPicker single value={[form.host]} onChange={([host]) => setForm({ ...form, host })} /></span>}</Field>
          <Field label="相手のポート" error={tried && form.host && !form.port ? "1〜65535 を入力してください" : undefined}>{(p) => <PortInput {...p} value={form.port} onChange={(port) => setForm({ ...form, port })} />}</Field>
        </>}
        {form.mode !== "client" && <Field label={form.mode === "udp" ? "このPCのポート（空欄なら自動）" : "待ち受けるポート"} error={tried ? portError : undefined}>{(p) => <PortInput {...p} value={form.localPort} onChange={(localPort) => setForm({ ...form, localPort })} />}</Field>}
        <Button variant="primary" className="w-full" disabledReason={nicTrouble(nic)} onClick={() => void open()}><Plug aria-hidden />{{ client: "接続を開始", server: "待ち受けを開始", udp: "UDPを開始" }[form.mode]}</Button>
        {nic && <p className="pt-2 text-text-muted">「{nic.name}」を使います</p>}
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-bar shrink-0 items-center gap-4 border-b border-border px-4">
          {session ? <><Button variant="quiet" disabled={!busy} onClick={() => void call("comm_close", { id: session.id })}><Unplug aria-hidden />切断</Button><span className="flex min-w-0 gap-3"><span className="truncate font-bold">{session.name}</span><span className="shrink-0 text-text-muted">{{ opening: "接続中", open: session.peers.length ? session.mode === "udp" ? "送受信できます" : `接続 ${session.peers.length}件` : "相手を待っています", closed: "終了" }[session.state]}</span></span></> : <span className="text-text-muted">接続していません</span>}
          <span className="ml-auto flex items-center gap-2"><Segmented label="文字コード" value={enc} onChange={setEnc} options={[{ value: "shift_jis", label: "Shift_JIS" }, { value: "utf-8", label: "UTF-8" }]} /><Segmented label="表示" value={view} onChange={setView} options={[{ value: "text", label: "文字" }, { value: "hex", label: "HEX" }]} /></span>
        </div>
        <div ref={log} role="log" aria-label="送受信の記録" tabIndex={0} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollTop + el.clientHeight > el.scrollHeight - 40 }} className="focus-inset min-h-0 flex-1 overflow-y-auto">
          {!session?.log.length && <EmptyMessage>{session ? "まだ送受信がありません" : "左で相手を決めて、始めてください"}</EmptyMessage>}
          {session && session.total > session.log.length && <p className="border-b border-border px-4 py-1 text-text-muted">古い {formatInt(session.total - session.log.length)}件は表示していません</p>}
          {session?.log.map((e) => (
            <div key={e.key} className="flex gap-4 border-b border-border px-4 py-1">
              <span className="shrink-0 text-text-muted">{clock(e.at)}</span>
              <span className={cn("w-12 shrink-0", e.kind === "sent" ? "text-brand" : "font-bold")}>{{ sent: "送信", got: "受信", note: "", bad: "" }[e.kind]}</span>
              {many && <span className="hidden w-field-md shrink-0 truncate text-text-muted md:block">{e.peer}</span>}
              {e.hex ? <><samp className="min-w-0 flex-1 break-all">{many && <span className="block text-text-muted md:hidden">{e.peer}</span>}{view === "hex" ? spaced(e.hex) : decode(e.hex, enc)}</samp><span className="shrink-0 text-text-muted">{formatInt(e.hex.length / 2)} バイト</span></> : <span className={cn("min-w-0 flex-1", e.kind === "bad" ? "text-danger" : "text-text-muted")}>{e.text}</span>}
            </div>
          ))}
        </div>
        <div className="flex shrink-0 flex-col gap-2 border-t border-border-strong p-4">
          <div className="flex flex-wrap items-center gap-4">
            <Segmented label="入力の形" value={kind} onChange={(k) => { const now = "hex" in read ? read.hex : null; if (now !== null && k !== kind) setText(k === "hex" ? spaced(now) : decode(now, enc)); setKind(k) }} options={[{ value: "text", label: "文字" }, { value: "hex", label: "HEX" }]} />
            <span className="flex items-center gap-2"><span className="text-text-muted">最後に付ける</span><Segmented label="最後に付けるデータ" value={tail || "none"} onChange={(v) => setTail(v === "none" ? "" : v)} options={TAILS.map(([v, label]) => ({ value: v || "none", label }))} /></span>
            {session && session.peers.length > 1 && <span className="flex items-center gap-2"><span className="text-text-muted">送り先</span><span className="w-field-md"><Select aria-label="送り先" value={peer} onChange={setPeer} options={[{ value: ALL, label: `すべて（${session.peers.length}件）` }, ...session.peers.map((p) => ({ value: p, label: p }))]} /></span></span>}
            <span className="ml-auto text-text-muted">{formatInt(hex.length / 2)} バイト</span>
          </div>
          <div className="flex items-end gap-2">
            <Textarea aria-label="送るデータ" rows={2} aria-invalid={bad ? true : undefined} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !isComposing(e)) { e.preventDefault(); if (!why) void send() } }} className="flex-1 resize-none" />
            <Button disabledReason={why} onClick={() => void send()}><Send aria-hidden />データを送信</Button>
          </div>
          {bad ? <p role="alert" className="truncate text-danger">{bad}</p> : <p className="truncate text-text-muted">{kind === "text" ? "制御文字は <STX> や <0x1F> の形で入れます。" : "02 30 31 03 の形で入れます。"}Enterで送信、Shift+Enterで改行</p>}
        </div>
      </div>
    </Page>
  )
}

// 全画面で共有する状態。NIC、台帳、監視、ツールどうしの受け渡し
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { useHistory, usePersistentState, useShortcut } from "@ui/lib/hooks"
import { undo as undoAction } from "@ui/toast"
import { call, failure, listen, type Device, type Info, type Ledger, type MonitorEvent, type Nic, type WatchState } from "./api"

export const NO_GROUP = "未分類"

/** React の外で持つ値。画面を離れても残り、変わると使っている画面だけ描き直す */
export class Shared<T> {
  private watchers = new Set<() => void>()
  constructor(public now: T) {}
  set = (next: T) => { this.now = next; this.watchers.forEach((w) => w()) }
  watch = (w: () => void) => { this.watchers.add(w); return () => { this.watchers.delete(w) } }
}
export const useShared = <T,>(s: Shared<T>) => useSyncExternalStore(s.watch, () => s.now)

/* ---------- 台帳や別のツールから、対象を引き継ぐ ---------- */
export type Tool = "ping" | "ports" | "arp" | "duplicate" | "capture" | "comm" | "monitor"
export interface Handoff { tool: Tool; targets: string[]; /** 開いたらすぐ始める */ start: boolean }
const handed = new Shared<Handoff | null>(null)
export const handTo = (tool: Tool, targets: string[], start = false) => { handed.set({ tool, targets, start }); location.hash = tool }
/** 引き継いだ対象を1回だけ受け取る */
export function useHandoff(tool: Tool, take: (h: Handoff) => void) {
  const h = useShared(handed), latest = useRef(take)
  latest.current = take
  useEffect(() => { if (h?.tool === tool) { handed.set(null); latest.current(h) } }, [h, tool])
}

/* ---------- 取り消し ---------- */
interface Act { /** 操作したときの入力の状態 */ at: unknown; undo: () => void; redo?: () => void }
const acts = new Map<string, { done: Act[]; undone: Act[] }>()
const still = { value: null, undo: () => {}, redo: () => {} }
/**
 * 入力の履歴と、登録や削除などの操作を、行った順に Ctrl+Z で戻す。
 * 操作したときの入力の状態を覚えておき、入力がその状態にあるときだけ、操作の方を戻す。
 * 戻り値で操作を記録すると、通知に付ける「元に戻す」が返る。
 */
export function useActs(key: string, h: { value: unknown; undo: () => void; redo: () => void } = still) {
  if (!acts.has(key)) acts.set(key, { done: [], undone: [] })
  const s = acts.get(key)!
  const back = (a: Act) => { s.done.splice(s.done.indexOf(a), 1); a.undo(); if (a.redo) s.undone.push(a) }
  const undo = () => { const a = s.done.at(-1); if (a && a.at === h.value) back(a); else h.undo() }
  const redo = () => { const a = s.undone.at(-1); if (a?.redo && a.at === h.value) { s.undone.pop(); s.done.push(a); a.redo() } else h.redo() }
  useShortcut("mod+z", undo); useShortcut("mod+shift+z", redo); useShortcut("mod+y", redo)
  return (undo: () => void, redo?: () => void) => { const a: Act = { at: h.value, undo, redo }; s.done.push(a); s.undone = []; return undoAction(() => { if (s.done.includes(a)) back(a) }) }
}
/** 調査の条件。端末に記憶し、Ctrl+Z で戻せる */
export function useInputs<T extends object>(key: string, initial: T) {
  const [saved, remember] = usePersistentState(key, initial), h = useHistory<T>(saved, { keep: key, shortcuts: false }), did = useActs(key, h)
  useEffect(() => remember(h.value), [h.value])
  return [h.value, (p: Partial<T>) => h.set((v) => ({ ...v, ...p })), did] as const
}

/* ---------- 台帳 ---------- */
const ledgerDiff = (from: Ledger, to: Ledger) => {
  const old = new Map(from.devices.map((d) => [d.id, d])), ids = new Set(to.devices.map((d) => d.id))
  return { groups: to.groups, upsert: to.devices.filter((d) => old.get(d.id) !== d), remove: from.devices.filter((d) => !ids.has(d.id)).map((d) => d.id), order: to.devices.map((d) => d.id) }
}

/** 直前に確かめた応答。台帳に出す */
export interface Seen { at: number; rtt: number | null }
export const seen = new Shared<Map<string, Seen>>(new Map())

function useAppState(first: Ledger) {
  const [info, setInfo] = useState<Info | null>(null)
  const [nics, setNics] = useState<Nic[] | null>(null)
  const [nicError, setNicError] = useState<string | null>(null)
  const [chosen, setNic] = usePersistentState<string>("nic", "")
  const [watches, setWatches] = useState<WatchState[]>([])
  const [storageError, setStorageError] = useState<string | null>(null)

  const ledger = useHistory<Ledger>(first, { keep: "ledger", shortcuts: false })
  const [saveError, setSaveError] = useState<string | null>(null)
  const saved = useRef(first), saving = useRef(false), wanted = useRef(ledger.value)
  wanted.current = ledger.value
  const save = async () => {
    if (saving.current) return
    saving.current = true
    try {
      while (saved.current !== wanted.current) {
        const next = wanted.current
        await call("ledger_save", { change: ledgerDiff(saved.current, next) })
        saved.current = next
      }
      setSaveError(null)
    } catch (e) { setSaveError(failure(e).message) }
    saving.current = false
  }
  useEffect(() => { void save() }, [ledger.value])

  const refreshInfo = () => call<Info>("app_info").then(setInfo, () => {})
  const refreshNics = () => call<Nic[]>("nics").then((n) => { setNics(n); setNicError(null) }, (e) => setNicError(failure(e).message))
  useEffect(() => {
    void refreshInfo(); void refreshNics()
    void call<WatchState[]>("monitor_states").then(setWatches, () => {})
    const timer = setInterval(refreshNics, 2000)
    // Npcap を後から入れて戻ってきたときに気付けるようにする
    addEventListener("focus", refreshInfo)
    const off = listen<MonitorEvent>("monitor", (e) => {
      if (e.kind === "storage") setStorageError(e.message)
      if (e.kind !== "sample") return
      setWatches((l) => l.map((w) => (w.watch.id === e.state.watch.id ? e.state : w)))
    })
    return () => { clearInterval(timer); removeEventListener("focus", refreshInfo); off() }
  }, [])

  // 前に選んだ NIC がなければ、実物でつながっているものから始める
  const nic = nics?.find((n) => n.guid === chosen) ?? nics?.find((n) => n.physical && n.up && n.addresses.length) ?? nics?.[0]
  const byIp = useMemo(() => { const m = new Map<string, Device>(); for (const d of ledger.value.devices) if (d.ip && !m.has(d.ip)) m.set(d.ip, d); return m }, [ledger.value.devices])
  return { info, refreshInfo, nics, setNics, nicError, refreshNics, nic, setNic, ledger, saveError, retrySave: save, byIp, watches, setWatches, storageError }
}
const Context = createContext<ReturnType<typeof useAppState>>(null!)
export const useApp = () => useContext(Context)
export function AppProvider({ first, children }: { first: Ledger; children: ReactNode }) {
  return <Context.Provider value={useAppState(first)}>{children}</Context.Provider>
}
export const newId = () => crypto.randomUUID()

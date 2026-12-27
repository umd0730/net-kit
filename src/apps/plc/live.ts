import { useSyncExternalStore } from "react"
import type { AndonKind } from "@ui/andon/andon"
import { initialMachines } from "./data"

// モック用。呼び出しの状態を、同じブラウザで開いた画面どうしで共有する。実際はサーバーで共有する

/** 規定時間。未対応のままこの分数を過ぎたら点滅させる */
export const LIMIT_MINUTES = 10
export const andonWord: Record<AndonKind, string> = { stop: "停止", call: "呼出", setup: "段取り", run: "運転", off: "計画外", lost: "通信断" }

export interface Signal { kind: AndonKind; since: number; /** 担当者が対応を始めた */ handled: boolean }
type Signals = Record<string, Signal>

const ago = (min: number) => Date.now() - min * 60_000
const start: Record<string, [AndonKind, number, boolean?]> = {
  p1: ["run", 96], p2: ["lost", 18], p3: ["stop", 14], p4: ["setup", 22, true], w1: ["run", 210], w2: ["call", 3], w3: ["run", 45],
  o1: ["run", 180], o2: ["off", 150], c1: ["run", 320], c2: ["off", 350], c3: ["lost", 4],
}
let signals: Signals = Object.fromEntries(initialMachines.map((m) => {
  const [kind, min, handled = false] = start[m.id]
  return [m.id, { kind, since: ago(min), handled }]
}))

const listeners = new Set<() => void>()
const apply = (next: Signals) => { signals = next; listeners.forEach((l) => l()) }

let channel: BroadcastChannel | null = null
try {
  channel = new BroadcastChannel("andon")
  channel.onmessage = (e: MessageEvent<Signals | "hello">) => (e.data === "hello" ? channel?.postMessage(signals) : apply(e.data))
  channel.postMessage("hello")
} catch {
  // 使えない環境では、この画面の中だけで動く
}

export function setSignal(id: string, patch: Partial<Signal>) {
  apply({ ...signals, [id]: { ...signals[id], ...patch } })
  channel?.postMessage(signals)
}
export const getSignals = () => signals
export const onSignals = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
export const useSignals = () => useSyncExternalStore(onSignals, getSignals)

export const minutesSince = (s: Signal, clock: number) => Math.max(0, Math.floor((clock - s.since) / 60_000))
/** 停止したまま誰も対応せず、規定時間を過ぎた */
export const isOverdue = (s: Signal, clock: number) => s.kind === "stop" && !s.handled && minutesSince(s, clock) >= LIMIT_MINUTES

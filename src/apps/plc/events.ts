import { useSyncExternalStore } from "react"
import type { AndonKind } from "@ui/andon/andon"
import { initialMachines, seedOf } from "./data"
import { getSignals, onSignals } from "./live"

// 設備の状態の履歴。過去24時間は種から作った架空データ、以後は呼び出しの操作をそのまま積む

export interface Span { machine: string; kind: AndonKind; from: number; /** 続いている間は null */ to: number | null }
export const spanKey = (s: Span) => `${s.machine}-${s.from}`

/** 停止などに付ける記録 */
export interface Note { reason: string; memo: string }
export type Notes = Record<string, Note>
export const reasons = ["金型の不具合", "材料待ち", "センサの異常", "搬送の詰まり", "品質の確認", "金型の交換", "材料の補充", "清掃", "通信の異常", "電源断"]

export const HOUR = 3_600_000
const MIN = 60_000
export const DAY_START = Date.now() - 24 * HOUR

function random(seed: number) {
  let a = seed * 2654435761
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

export const notes: Notes = {}
const past: Record<string, Span[]> = {}
for (const m of initialMachines) {
  const r = random(seedOf(m.id + m.name)), between = (a: number, b: number) => Math.round(a + r() * (b - a)) * MIN
  const steady = m.id.startsWith("c"), end = getSignals()[m.id].since
  const list: Span[] = []
  let t = DAY_START - between(10, 60)
  const push = (kind: AndonKind, length: number) => { if (t < end) { const to = Math.min(end, t + length); list.push({ machine: m.id, kind, from: t, to }); t = to } }
  // 夜間は止める設備と、動かし続ける設備がある
  const night = steady ? null : { from: Date.now() - 19 * HOUR + between(-20, 20), to: Date.now() - 11.5 * HOUR + between(-20, 20) }
  while (t < end) {
    if (night && t >= night.from && t < night.to) { push("off", night.to - t); push("setup", between(10, 25)); continue }
    push("run", steady ? between(180, 420) : between(18, 95))
    if (night && t >= night.from && t < night.to) continue
    const p = r()
    if (steady) push(p < 0.5 ? "stop" : "lost", between(3, 12))
    else if (p < 0.42) push("stop", between(3, 26))
    else if (p < 0.68) push("setup", between(12, 34))
    else if (p < 0.94) push("call", between(2, 9))
    else push("lost", between(2, 6))
  }
  // 今の状態と同じ状態が続かないように、最後の区間を分ける
  const tail = list.at(-1)!, now = getSignals()[m.id].kind
  if (tail.kind === now && now === "run") { tail.to = end - Math.min(8 * MIN, (end - tail.from) / 2); list.push({ machine: m.id, kind: "stop", from: tail.to, to: end }) }
  else if (tail.kind === now) tail.kind = "run"
  past[m.id] = list
  const usual: Partial<Record<AndonKind, number[]>> = { stop: [0, 1, 2, 3, 4], setup: [5, 7], call: [6, 4], lost: [8, 9] }
  for (const s of list) {
    const choice = usual[s.kind]
    if (choice && r() < 0.72) notes[spanKey(s)] = { reason: reasons[choice[Math.floor(r() * choice.length)]], memo: "" }
  }
}

const build = () => Object.fromEntries(initialMachines.map((m) => { const s = getSignals()[m.id]; return [m.id, [...past[m.id], { machine: m.id, kind: s.kind, from: s.since, to: null }]] })) as Record<string, Span[]>
let last = getSignals()
let spans = build()
const listeners = new Set<() => void>()
onSignals(() => {
  const next = getSignals()
  for (const m of initialMachines) if (next[m.id].since !== last[m.id].since || next[m.id].kind !== last[m.id].kind) past[m.id] = [...past[m.id], { machine: m.id, kind: last[m.id].kind, from: last[m.id].since, to: next[m.id].since }]
  last = next
  spans = build()
  listeners.forEach((l) => l())
})
export const useSpans = () => useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l) } }, () => spans)

/** その時刻の状態。区間は古い順に隙間なく並んでいるので、二分して探す */
export function spanAt(list: Span[], t: number) {
  let lo = 0, hi = list.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid].from <= t) lo = mid + 1; else hi = mid }
  return list[lo - 1] as Span | undefined
}
/** 表示範囲の稼働率。計画外と通信断の時間は分母から除く */
export function uptime(list: Span[], from: number, to: number) {
  let run = 0, all = 0
  for (const s of list) {
    const length = Math.min(to, s.to ?? to) - Math.max(from, s.from)
    if (length <= 0 || s.kind === "off" || s.kind === "lost") continue
    all += length
    if (s.kind === "run") run += length
  }
  return all ? (run / all) * 100 : null
}

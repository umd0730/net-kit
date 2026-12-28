// 画面と Rust 側のやり取り。型は src-tauri の構造体と同じ形にする
import { Channel, invoke } from "@tauri-apps/api/core"
import { listen as tauriListen } from "@tauri-apps/api/event"

export interface NicAddress { ip: string; prefix: number; state: "ok" | "checking" | "duplicate" | "invalid" }
export interface IpConfig { dhcp: boolean; addresses: { ip: string; prefix: number }[]; gateways: string[]; dnsAuto: boolean; dns: string[] }
export interface Counters { inBytes: number; outBytes: number; inPackets: number; outPackets: number; inErrors: number; outErrors: number; inDiscards: number; outDiscards: number }
export interface Nic {
  guid: string; index: number; name: string; description: string; mac: string; kind: "ethernet" | "wifi" | "other"; physical: boolean; up: boolean
  speedIn: number; speedOut: number; mtu: number; addresses: NicAddress[]; gateways: string[]; dns: string[]; dhcpServer: string | null; config: IpConfig | null; counters: Counters
}
export interface Info { version: string; admin: boolean; npcap: string | null; data: string; ouiDate: string }
export interface Device { id: string; group: string; name: string; ip: string; mac: string; maker: string; model: string; place: string; note: string }
export interface Ledger { groups: string[]; devices: Device[] }
export interface Profile { id: number; group: string; name: string; config: IpConfig }
export interface IpChange { id: number; at: number; nic: string; nicName: string; label: string; before: IpConfig; after: IpConfig }

export type Reply = { kind: "ok"; rtt: number; ttl: number } | { kind: "timeout" } | { kind: "unreachable"; from: string | null } | { kind: "failed"; message: string }
export interface PingEvent { ip: string; seq: number; at: number; reply: Reply }
export interface PortEvent { ip: string; port: number; state: "open" | "refused" | "timeout" | "unreachable" | "failed"; took: number | null; message: string | null }
export interface Owner { mac: string; vendor: string | null; count: number }
export type ArpEvent = { kind: "method"; method: "npcap" | "windows" } | { kind: "found"; ip: string; owners: Owner[]; own: boolean } | { kind: "progress"; done: number; total: number }
export interface Vendor { input: string; mac: string | null; vendor: string | null; kind: "found" | "unknown" | "local" | "multicast" | "invalid" }

export interface Watch { id: number; name: string; host: string; method: "ping" | "tcp"; port: number; nic: string; intervalMs: number; timeoutMs: number; fails: number; enabled: boolean }
export interface WatchState { watch: Watch; state: "waiting" | "up" | "down" | "stopped"; since: number | null; last: { at: number; rtt: number | null } | null; reason: string | null }
export interface Bucket { at: number; sent: number; ok: number; avg: number | null; min: number | null; max: number | null }
export interface Outage { id: number; watch: number; name: string; host: string; downAt: number; upAt: number | null; stoppedAt: number | null; reason: string }
export type MonitorEvent = { kind: "sample"; state: WatchState } | { kind: "outage"; outage: Outage } | { kind: "storage"; message: string | null }

export interface Filter { hosts: string[]; ports: number[]; proto: "" | "arp" | "icmp" | "tcp" | "udp" }
export interface Packet { no: number; at: number; src: string; dst: string; label: string; proto: string; len: number; info: string }
export interface CaptureStatus { running: boolean; packets: number; bytes: number; dropped: number; ended: string | null; engine: "npcap" | "raw" }
export interface Layer { name: string; at: number; len: number; fields: { name: string; value: string; at: number; len: number }[] }
export interface PacketDetail { row: Packet; layers: Layer[]; hex: string; truncated: boolean }

export interface CommSpec { mode: "client" | "server" | "udp"; nic: string; host: string | null; port: number; localPort: number }
export type CommEvent = { id: number; at: number } & (
  | { kind: "opened"; local: string } | { kind: "joined"; peer: string } | { kind: "left"; peer: string; message: string | null }
  | { kind: "data"; peer: string; sent: boolean; hex: string } | { kind: "failed"; message: string } | { kind: "closed"; message: string | null })

export interface Failure { code: string; message: string }
export const failure = (e: unknown): Failure => (e && typeof e === "object" && "message" in e ? { code: "code" in e ? String(e.code) : "", message: String(e.message) } : { code: "", message: String(e) })

const inApp = "__TAURI_INTERNALS__" in window
// 開発中にブラウザで開いたときだけ、見本の応答を使う。製品のビルドには入らない
const demo = import.meta.env.DEV && !inApp ? import("./demo") : null

export async function call<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  if (demo) return (await demo).call(cmd, args) as Promise<T>
  return invoke<T>(cmd, args)
}
/** 途中の結果を on で受け取りながら、終わるまで待つ */
export async function stream<E>(cmd: string, args: Record<string, unknown>, on: (e: E) => void): Promise<void> {
  if (demo) return (await demo).stream(cmd, args, on as (e: unknown) => void)
  const channel = new Channel<E>()
  channel.onmessage = on
  await invoke(cmd, { ...args, on: channel })
}
export function listen<E>(name: string, on: (e: E) => void): () => void {
  let off: (() => void) | null = null, gone = false
  const ready = demo ? demo.then((d) => d.listen(name, on as (e: unknown) => void)) : tauriListen<E>(name, (e) => on(e.payload))
  void ready.then((f) => { if (gone) f(); else off = f })
  return () => { gone = true; off?.() }
}

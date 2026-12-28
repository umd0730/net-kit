// ブラウザだけで画面を開くときの、見本の応答。画面の開発と検査に使い、製品のビルドには入らない
import type { ArpEvent, Bucket, CommEvent, Device, Filter, IpChange, IpConfig, Ledger, MonitorEvent, Nic, Outage, Packet, PacketDetail, PingEvent, PortEvent, Profile, Vendor, Watch, WatchState } from "./api"
import { fromInt, toInt } from "./net"

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** 同じ入力なら同じ値になる 0〜1 */
const noise = (n: number) => { const x = Math.sin(n * 12.9898) * 43758.5453; return x - Math.floor(x) }
const listeners = new Map<string, Set<(e: unknown) => void>>()
const emit = (name: string, e: MonitorEvent | CommEvent) => listeners.get(name)?.forEach((f) => f(e))
export function listen(name: string, on: (e: unknown) => void) {
  const s = listeners.get(name) ?? new Set()
  listeners.set(name, s.add(on))
  return () => { s.delete(on) }
}

const dhcp: IpConfig = { dhcp: true, addresses: [], gateways: [], dnsAuto: true, dns: [] }
const fixed = (ip: string, prefix = 24): IpConfig => ({ dhcp: false, addresses: [{ ip, prefix }], gateways: [], dnsAuto: false, dns: [] })
const base = { mtu: 1500, physical: true, speedIn: 1e9, speedOut: 1e9, gateways: [], dns: [], dhcpServer: null }
const quiet = { inErrors: 0, outErrors: 0, inDiscards: 0, outDiscards: 0 }
let nics: Nic[] = [
  { ...base, guid: "{A1}", index: 12, name: "イーサネット", description: "Intel(R) Ethernet Connection (17) I219-LM", mac: "3C-52-82-5E-11-A0", kind: "ethernet", up: true, addresses: [{ ip: "192.168.3.100", prefix: 24, state: "ok" }], config: fixed("192.168.3.100"), counters: { ...quiet, inBytes: 8_412_004_122, outBytes: 1_204_551_020, inPackets: 9_120_441, outPackets: 4_120_333 } },
  { ...base, guid: "{A2}", index: 15, name: "イーサネット 2", description: "ASIX USB to Gigabit Ethernet Family Adapter", mac: "00-0E-C6-81-4F-22", kind: "ethernet", up: false, speedIn: 0, speedOut: 0, addresses: [], config: fixed("192.168.1.200"), counters: { ...quiet, inBytes: 40_122, outBytes: 91_200, inPackets: 210, outPackets: 802, inErrors: 14, inDiscards: 3 } },
  { ...base, guid: "{A3}", index: 8, name: "Wi-Fi", description: "Intel(R) Wi-Fi 6E AX211 160MHz", mac: "F4-26-79-03-7C-5D", kind: "wifi", up: true, speedIn: 866_700_000, speedOut: 866_700_000, addresses: [{ ip: "10.20.8.141", prefix: 22, state: "ok" }], gateways: ["10.20.8.1"], dns: ["10.20.0.10", "10.20.0.11"], dhcpServer: "10.20.8.1", config: dhcp, counters: { ...quiet, inBytes: 2_120_004_122, outBytes: 204_551_020, inPackets: 2_120_441, outPackets: 820_333 } },
  { ...base, guid: "{A4}", index: 31, name: "vEthernet (Default Switch)", description: "Hyper-V Virtual Ethernet Adapter", mac: "00-15-5D-7A-01-00", kind: "ethernet", physical: false, up: true, speedIn: 1e10, speedOut: 1e10, addresses: [{ ip: "172.28.64.1", prefix: 20, state: "ok" }], config: fixed("172.28.64.1", 20), counters: { ...quiet, inBytes: 0, outBytes: 1_204_020, inPackets: 0, outPackets: 4_333 } },
]
const rows = [
  ["搬送ライン", "搬送 主幹PLC", "192.168.3.39", "28-E9-8E-01-20-3A", "三菱電機", "R08ENCPU", "1号盤", ""],
  ["搬送ライン", "搬送 GOT", "192.168.3.18", "28-E9-8E-14-07-B1", "三菱電機", "GT2712-STBA", "操作盤A", ""],
  ["搬送ライン", "入庫 バーコードリーダー", "192.168.3.51", "00-01-FC-5A-20-11", "キーエンス", "SR-2000", "入庫コンベヤ", "読取完了でTCP送信"],
  ["搬送ライン", "出庫 バーコードリーダー", "192.168.3.52", "00-01-FC-5A-20-19", "キーエンス", "SR-2000", "出庫コンベヤ", ""],
  ["搬送ライン", "搬送 サーボアンプ用 リモートI/Oユニット（増設2台目）", "192.168.3.61", "", "三菱電機", "NZ2GN2B1-32DT", "2号盤", "予備の接点あり"],
  ["検査装置", "検査 PLC", "192.168.3.110", "00-00-0A-41-5C-02", "オムロン", "NX102-9000", "検査盤", ""],
  ["検査装置", "外観検査 PC", "192.168.3.120", "84-A9-3E-10-7F-4C", "HP", "Z2 Mini G9", "検査室", "Windows 11 IoT"],
  ["検査装置", "カメラコントローラー", "192.168.3.121", "00-01-FC-77-02-E0", "キーエンス", "XG-X2900", "検査室", ""],
  ["充填機", "充填 PLC", "192.168.0.10", "", "キーエンス", "KV-8000", "充填機 本体", "別ネットワーク"],
  ["充填機", "充填 タッチパネル", "", "", "", "", "充填機 本体", "IP未設定"],
]
let ledger: Ledger = { groups: ["搬送ライン", "検査装置", "充填機"], devices: rows.map(([group, name, ip, mac, maker, model, place, note], i): Device => ({ id: `d${i}`, group, name, ip, mac, maker, model, place, note })) }
let profiles: Profile[] = [
  { id: 1, group: "搬送ライン", name: "搬送ライン 調整用", config: fixed("192.168.3.100") },
  { id: 2, group: "充填機", name: "充填機 調整用", config: fixed("192.168.0.200") },
  { id: 3, group: "", name: "事務所（自動取得）", config: dhcp },
]
const now = () => Date.now(), start = now()
let changes: IpChange[] = [
  { id: 2, at: start - 42 * 60_000, nic: "{A1}", nicName: "イーサネット", label: "搬送ライン 調整用", before: fixed("192.168.0.200"), after: fixed("192.168.3.100") },
  { id: 1, at: start - 26 * 3_600_000, nic: "{A1}", nicName: "イーサネット", label: "充填機 調整用", before: dhcp, after: fixed("192.168.0.200") },
]

/** 応答する機器と、おおよその応答時間（マイクロ秒） */
const alive = new Map([["192.168.3.39", 900], ["192.168.3.18", 1400], ["192.168.3.51", 2100], ["192.168.3.61", 700], ["192.168.3.110", 1100], ["192.168.3.120", 600], ["192.168.3.121", 1700], ["192.168.3.1", 500], ["192.168.3.77", 3200], ["192.168.3.100", 40]])
const macs: Record<string, [string, string | null][]> = {
  "192.168.3.39": [["28-E9-8E-01-20-3A", "Mitsubishi Electric Corporation"]], "192.168.3.18": [["28-E9-8E-14-07-B1", "Mitsubishi Electric Corporation"]],
  "192.168.3.51": [["00-01-FC-5A-20-11", "Keyence Corporation"]], "192.168.3.110": [["00-00-0A-41-5C-02", "OMRON TATEISI ELECTRONICS CO."], ["B8-27-EB-10-22-31", "Raspberry Pi Foundation"]],
  "192.168.3.61": [["28-E9-8E-30-11-08", "Mitsubishi Electric Corporation"]], "192.168.3.120": [["84-A9-3E-10-7F-4C", "Hewlett Packard"]], "192.168.3.121": [["00-01-FC-77-9A-04", "Keyence Corporation"]],
  "192.168.3.1": [["00-A0-DE-C4-19-70", "YAMAHA CORPORATION"]], "192.168.3.77": [["9A-3F-11-20-C8-01", null]], "192.168.3.100": [["3C-52-82-5E-11-A0", "Hewlett Packard"]],
}
const rtt = (ip: string, k: number) => Math.round((alive.get(ip) ?? 1200) * (0.8 + noise(k + toInt(ip)) * 0.6) + (noise(k * 7 + toInt(ip)) > 0.97 ? 9000 : 0))

/* ---------- 監視 ---------- */
const watch = (id: number, name: string, host: string, over: Partial<Watch> = {}): Watch => ({ id, name, host, method: "ping", port: 0, nic: "{A1}", intervalMs: 1000, timeoutMs: 1000, fails: 3, enabled: true, ...over })
let watches: Watch[] = [watch(1, "搬送 主幹PLC", "192.168.3.39"), watch(2, "搬送 GOT", "192.168.3.18"), watch(3, "入庫 バーコードリーダー", "192.168.3.51", { method: "tcp", port: 9004 }), watch(4, "出庫 バーコードリーダー", "192.168.3.52"), watch(5, "検査 PLC", "192.168.3.110"), watch(6, "外観検査 PC", "192.168.3.120", { enabled: false })]
/** 通信断の見本。監視の番号、何分前から、何分間（null は継続中）、理由 */
const breaks: [number, number, number | null, string][] = [[4, 7, null, "応答なし"], [3, 21, 2, "接続拒否"], [1, 48, 0.4, "応答なし"], [4, 55, 6, "応答なし"], [2, 190, 1, "このPCのNICが切断"], [1, 190, 1, "このPCのNICが切断"]]
const outages = (): Outage[] => breaks.map(([w, ago, len, reason], i) => { const x = watches.find((y) => y.id === w); return { id: i + 1, watch: w, name: x?.name ?? "", host: x?.host ?? "", downAt: start - ago * 60_000, upAt: len === null ? null : start - (ago - len) * 60_000, stoppedAt: null, reason } }).sort((a, b) => b.downAt - a.downAt)
const broken = (w: number, t: number) => breaks.find(([id, ago, len]) => id === w && t >= start - ago * 60_000 && (len === null || t < start - (ago - len) * 60_000))
const stateOf = (w: Watch): WatchState => {
  const at = now(), b = broken(w.id, at)
  return { watch: w, state: !w.enabled ? "stopped" : b ? "down" : "up", since: b ? start - b[1] * 60_000 : start - 7_200_000, last: { at, rtt: b ? null : rtt(w.host, Math.floor(at / 1000)) }, reason: b?.[3] ?? null }
}
setInterval(() => watches.filter((w) => w.enabled).forEach((w) => emit("monitor", { kind: "sample", state: stateOf(w) })), 1000)
function buckets(id: number, from: number, to: number, step: number): Bucket[] {
  const w = watches.find((x) => x.id === id), out: Bucket[] = []
  if (!w) return out
  for (let t = Math.ceil(Math.max(from, start - 4 * 3_600_000) / step) * step; t < Math.min(to, now()); t += step) {
    const sent = Math.max(1, Math.round(step / w.intervalMs)), b = broken(id, t), v = rtt(w.host, t / step)
    out.push({ at: t, sent, ok: b ? 0 : sent, avg: b ? null : v, min: b ? null : Math.round(v * 0.8), max: b ? null : Math.round(v * (1.1 + noise(t / step + id) * 0.5)) })
  }
  return out
}

/* ---------- キャプチャ ---------- */
const talks: [string, string, string, string, number, number][] = [
  ["192.168.3.100", "192.168.3.39", "MELSEC", "tcp", 51002, 5007], ["192.168.3.39", "192.168.3.100", "MELSEC", "tcp", 5007, 51002], ["192.168.3.18", "192.168.3.39", "MELSEC", "tcp", 49211, 5006], ["192.168.3.39", "192.168.3.18", "MELSEC", "tcp", 5006, 49211],
  ["192.168.3.51", "192.168.3.39", "TCP", "tcp", 9004, 61022], ["192.168.3.100", "192.168.3.51", "ICMP", "icmp", 0, 0], ["192.168.3.110", "192.168.3.255", "UDP", "udp", 2989, 2990], ["192.168.3.77", "192.168.3.52", "ARP", "arp", 0, 0],
]
function packetAt(i: number) {
  const [src, dst, label, proto, sport, dport] = talks[Math.floor(noise(i) * talks.length)], size = Math.floor(noise(i + 9) * 180)
  const info = proto === "arp" ? `${dst} のMACアドレスの問い合わせ` : proto === "icmp" ? `Ping 要求 識別子 1 番号 ${i}` : `${sport} → ${dport}  ${proto === "tcp" ? (size < 40 ? "ACK" : "ACK PSH") : ""}  ${size} バイト`
  return { no: i + 1, at: (start - 60_000) * 1000 + i * 41_377, src, dst, label, proto, len: proto === "arp" ? 60 : 54 + size, info, sport, dport } satisfies Packet & { sport: number; dport: number }
}
const captures = new Map<number, { from: number; to: number | null }>()
const count = (id: number) => { const c = captures.get(id); return c ? Math.min(5000, 240 + Math.floor(((c.to ?? performance.now()) - c.from) / 40)) : 0 }
const hit = (p: ReturnType<typeof packetAt>, f: Filter) => (!f.hosts.length || f.hosts.includes(p.src) || f.hosts.includes(p.dst)) && (!f.ports.length || f.ports.includes(p.sport) || f.ports.includes(p.dport)) && (!f.proto || f.proto === p.proto)
function detail(no: number): PacketDetail {
  const row = packetAt(no - 1), bytes = Array.from({ length: row.len }, (_, i) => Math.floor(noise(no * 31 + i) * 256))
  const field = (name: string, value: string, at: number, len: number) => ({ name, value, at, len })
  return { row, truncated: false, hex: bytes.map((b) => b.toString(16).padStart(2, "0")).join(""), layers: [
    { name: "Ethernet", at: 0, len: 14, fields: [field("宛先MAC", "28-E9-8E-01-20-3A", 0, 6), field("送信元MAC", "3C-52-82-5E-11-A0", 6, 6), field("種類", "0x0800", 12, 2)] },
    { name: "IPv4", at: 14, len: 20, fields: [field("送信元", row.src, 26, 4), field("宛先", row.dst, 30, 4), field("全長", `${row.len - 14} バイト`, 16, 2), field("TTL", "128", 22, 1)] },
    { name: "TCP", at: 34, len: 20, fields: [field("送信元ポート", String(row.sport), 34, 2), field("宛先ポート", String(row.dport), 36, 2), field("シーケンス番号", "2381120441", 38, 4), field("フラグ", "ACK PSH", 47, 1)] },
    ...(row.len > 54 ? [{ name: "データ", at: 54, len: row.len - 54, fields: [] }] : []),
  ] }
}

/* ---------- 命令 ---------- */
const targets = (s: string) => s.split(/[\s,、]+/).filter(Boolean).flatMap((w) => {
  const [a, b] = w.split("-"), [ip, p] = w.split("/")
  if (p) { const size = 2 ** (32 - Number(p)), first = Math.floor(toInt(ip) / size) * size; return Array.from({ length: Math.min(1024, size - 2) }, (_, i) => fromInt(first + 1 + i)) }
  const from = toInt(a), to = b ? (b.includes(".") ? toInt(b) : from - (from % 256) + Number(b)) : from
  return Array.from({ length: Math.min(1024, to - from + 1) }, (_, i) => fromInt(from + i))
})
const stopped = new Set<number>()
const vendors: Record<string, string> = { "28E98E": "Mitsubishi Electric Corporation", "0001FC": "Keyence Corporation", "00000A": "OMRON TATEISI ELECTRONICS CO.", "3C5282": "Hewlett Packard", "00A0DE": "YAMAHA CORPORATION" }
const csv = [["設備", "機器名", "IPアドレス", "MACアドレス", "メーカー", "型式", "設置場所", "備考"], ["搬送ライン", "搬送 主幹PLC", "192.168.3.39", "28:e9:8e:01:20:3a", "三菱電機", "R08ENCPU", "1号盤 上段", ""], ["塗装ライン", "塗装 PLC", "192.168.5.10", "", "三菱電機", "FX5U-64MT/ES", "塗装盤", ""], ["塗装ライン", "塗装 温調計", "192.168.5.999", "", "オムロン", "E5CC", "乾燥炉", ""]]

export async function call(cmd: string, a: Record<string, unknown>): Promise<unknown> {
  await wait(20)
  const id = a.id as number
  switch (cmd) {
    case "app_info": return { version: "0.1.0", admin: false, npcap: "Npcap version 1.90, based on libpcap version 1.10.6", data: "C:\\Users\\hozen\\AppData\\Local\\jp.netkit.desktop", ouiDate: "2026/12/25" }
    case "nics": nics = nics.map((n) => (n.up ? { ...n, counters: { ...n.counters, inBytes: n.counters.inBytes + 84_000, outBytes: n.counters.outBytes + 21_000, inPackets: n.counters.inPackets + 90, outPackets: n.counters.outPackets + 60 } } : n)); return nics
    case "ledger_load": return ledger
    case "ledger_save": { const c = a.change as { groups: string[]; upsert: Device[]; order: string[] }, m = new Map([...ledger.devices, ...c.upsert].map((d) => [d.id, d])); ledger = { groups: c.groups, devices: c.order.map((i) => m.get(i)!) }; return null }
    case "csv_open": return { name: "機器一覧.csv", rows: csv }
    case "csv_save": return `C:\\Users\\hozen\\Documents\\${String(a.name)}`
    case "capture_export": return [`C:\\Users\\hozen\\Documents\\${String(a.name)}`, count(id)]
    case "ip_apply": {
      await wait(600)
      const c = a.config as IpConfig
      nics = nics.map((n) => {
        if (n.guid !== a.guid) return n
        changes = [{ id: changes.length + 1, at: now(), nic: n.guid, nicName: n.name, label: String(a.label), before: n.config!, after: c }, ...changes]
        return { ...n, config: c, addresses: c.dhcp ? [{ ip: "192.168.3.131", prefix: 24, state: "ok" }] : c.addresses.map((x) => ({ ...x, state: "ok" })), gateways: c.gateways, dns: c.dns }
      })
      return nics
    }
    case "ip_changes": return changes
    case "profiles": return profiles
    case "profile_save": { const p = a.profile as Profile, n = p.id || Math.max(0, ...profiles.map((x) => x.id)) + 1; profiles = [...profiles.filter((x) => x.id !== n), { ...p, id: n }]; return n }
    case "profile_remove": profiles = profiles.filter((p) => p.id !== id); return null
    case "parse_targets": return targets(String(a.text))
    case "parse_ports": return String(a.text).split(/[\s,、]+/).filter(Boolean).flatMap((w) => { const [x, y] = w.split("-").map(Number); return Array.from({ length: (y || x) - x + 1 }, (_, i) => x + i) })
    case "run_stop": stopped.add(a.run as number); return null
    case "vendors": return (a.macs as string[]).map((m): Vendor => {
      const hex = m.replace(/[^0-9a-f]/gi, "").toUpperCase(), v = vendors[hex.slice(0, 6)] ?? null
      if (hex.length < 6 || /[g-z]/i.test(m)) return { input: m, mac: null, vendor: null, kind: "invalid" }
      return { input: m, mac: hex.match(/../g)!.join("-"), vendor: v, kind: v ? "found" : parseInt(hex.slice(0, 2), 16) & 2 ? "local" : "unknown" }
    })
    case "monitor_states": return watches.map(stateOf)
    case "monitor_save":
      for (const w of a.list as Watch[]) { const n = w.id || Math.max(0, ...watches.map((x) => x.id)) + 1; watches = watches.some((x) => x.id === n) ? watches.map((x) => (x.id === n ? w : x)) : [...watches, { ...w, id: n }] }
      return watches.map(stateOf)
    case "monitor_remove": watches = watches.filter((w) => !(a.ids as number[]).includes(w.id)); return watches.map(stateOf)
    case "monitor_buckets": return Object.fromEntries((a.ids as number[]).map((i) => [i, buckets(i, a.from as number, a.to as number, a.step as number)]))
    case "monitor_outages": return outages().filter((o) => o.downAt < (a.to as number) && (o.upAt ?? now()) >= (a.from as number))
    case "capture_start": captures.set(id, { from: performance.now(), to: null }); return { running: true, packets: 0, bytes: 0, dropped: 0, ended: null, engine: "npcap" }
    case "capture_stop": { const c = captures.get(id); if (c) c.to = performance.now(); return null }
    case "capture_close": captures.delete(id); return null
    case "capture_status": return { running: captures.get(id)?.to === null, packets: count(id), bytes: count(id) * 128, dropped: 0, ended: null, engine: "npcap" }
    case "capture_page": { const all = Array.from({ length: count(id) }, (_, i) => packetAt(i)).filter((p) => hit(p, a.filter as Filter)), from = a.offset as number; return { total: all.length, rows: all.slice(from, from + (a.limit as number)) } }
    case "capture_detail": return detail(a.no as number)
    case "comm_open": {
      const s = a.spec as { mode: string; host: string | null; port: number; localPort: number }, peer = s.mode === "server" ? "192.168.3.51:9004" : `${s.host ?? "192.168.3.51"}:${s.port}`
      setTimeout(() => {
        emit("comm", { kind: "opened", id, at: now(), local: `192.168.3.100:${s.localPort || 51044}` })
        if (s.mode !== "udp") emit("comm", { kind: "joined", id, at: now(), peer })
        if (s.mode === "server" && s.localPort === 5001) for (const other of ["192.168.3.52:9004", "192.168.3.51:9010"]) { emit("comm", { kind: "joined", id, at: now(), peer: other }); setTimeout(() => emit("comm", { kind: "data", id, at: now(), peer: other, sent: false, hex: "023439303132333435363738393403" }), 150) }
        for (const [i, hex] of ["023439303132333435363738393403", "024e47030d0a"].entries()) setTimeout(() => emit("comm", { kind: "data", id, at: now(), peer, sent: false, hex }), 100 + i * 100)
      }, 50)
      return null
    }
    case "comm_send": emit("comm", { kind: "data", id, at: now(), peer: String(a.peer) || "192.168.3.51:9004", sent: true, hex: String(a.hex) }); return null
    case "comm_close": emit("comm", { kind: "closed", id, at: now(), message: null }); return null
    default: return null
  }
}

export async function stream(cmd: string, a: Record<string, unknown>, on: (e: unknown) => void) {
  const run = a.run as number, spec = a.spec as { targets: string[]; count: number; ports: number[]; rounds: number }
  const pause = async (i: number) => { if (i % 16 === 0) await wait(10); return !stopped.has(run) }
  if (cmd === "ping") for (let seq = 1; seq <= spec.count; seq++) for (const [i, ip] of spec.targets.entries()) {
    if (!(await pause(i))) return
    on({ ip, seq, at: now(), reply: !alive.has(ip) || (ip.endsWith(".121") && seq % 3 === 0) ? { kind: "timeout" } : { kind: "ok", rtt: rtt(ip, seq), ttl: ip.endsWith(".120") ? 128 : 64 } } satisfies PingEvent)
  }
  if (cmd === "ports") for (const [i, ip] of spec.targets.entries()) for (const port of spec.ports) {
    if (!(await pause(i * spec.ports.length))) return
    const n = noise(toInt(ip) + port), state = !alive.has(ip) ? "timeout" : n > 0.62 ? "open" : n > 0.15 ? "refused" : "timeout"
    on({ ip, port, state, took: state === "open" ? rtt(ip, port) : null, message: null } satisfies PortEvent)
  }
  if (cmd === "arp") {
    on({ kind: "method", method: "npcap" } satisfies ArpEvent)
    const total = spec.targets.length * spec.rounds
    for (let r = 1; r <= spec.rounds; r++) for (const [i, ip] of spec.targets.entries()) {
      if (!(await pause(i))) return
      if (macs[ip]) on({ kind: "found", ip, own: ip === "192.168.3.100", owners: macs[ip].slice(0, r > 1 ? 2 : 1).map(([mac, vendor], k) => ({ mac, vendor, count: r - k })) } satisfies ArpEvent)
      on({ kind: "progress", done: (r - 1) * spec.targets.length + i + 1, total } satisfies ArpEvent)
    }
  }
}

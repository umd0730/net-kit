// アドレスの読み書きと、画面に出す形
import { toHalfWidth } from "@ui/lib/input"
import type { Device, IpConfig, Nic } from "./api"

export const isIp = (s: string) => /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?!$)|$)){4}$/.test(s)
export const toInt = (ip: string) => ip.split(".").reduce((n, x) => n * 256 + Number(x), 0)
export const fromInt = (n: number) => [24, 16, 8, 0].map((b) => Math.floor(n / 2 ** b) % 256).join(".")
export const maskOf = (prefix: number) => fromInt(2 ** 32 - 2 ** (32 - prefix))
/** 255.255.255.0、/24、24 のどれでも。読めなければ null */
export function prefixOf(s: string): number | null {
  const t = toHalfWidth(s).replace(/^\//, "")
  if (/^\d{1,2}$/.test(t)) return Number(t) >= 1 && Number(t) <= 32 ? Number(t) : null
  if (!isIp(t)) return null
  const bits = toInt(t).toString(2).padStart(32, "0")
  return /^1+0*$/.test(bits) ? bits.lastIndexOf("1") + 1 : null
}
const net = (ip: string, prefix: number) => Math.floor(toInt(ip) / 2 ** (32 - prefix))
export const sameSubnet = (a: string, b: string, prefix: number) => net(a, prefix) === net(b, prefix)
export const cidr = (ip: string, prefix: number) => `${fromInt(net(ip, prefix) * 2 ** (32 - prefix))}/${prefix}`

/** 28E98E010203 や 28:e9:… を 28-E9-8E-01-02-03 にする。MAC でなければそのまま返す */
export function cleanMac(s: string) {
  const t = toHalfWidth(s), hex = t.replace(/[\s:.-]/g, "")
  return /^[0-9a-f]{12}$/i.test(hex) ? hex.toUpperCase().match(/../g)!.join("-") : t
}
export const isMac = (s: string) => /^(?:[0-9A-F]{2}-){5}[0-9A-F]{2}$/.test(s)

/* 宛先の札。「搬送PLC 192.168.3.39」のように、名前の後に範囲を書く。範囲だけでもよい */
export const rangeOf = (tag: string) => tag.trim().split(/\s+/).at(-1) ?? ""
export const deviceTag = (d: Pick<Device, "name" | "ip">) => `${d.name.replace(/[,、\n]/g, " ").trim()} ${d.ip}`.trim()
export const isRange = (s: string) => {
  const [a, b, ...rest] = s.split(/[-~〜]/)
  if (rest.length) return false
  if (b !== undefined) return isIp(a) && (isIp(b) || (/^\d{1,3}$/.test(b) && Number(b) < 256))
  const [ip, p, ...more] = s.split("/")
  return !more.length && isIp(ip) && (p === undefined || (/^\d{1,2}$/.test(p) && Number(p) <= 32))
}
export const isPorts = (s: string) => { const m = s.match(/^(\d{1,5})(?:-(\d{1,5}))?$/); return !!m && Number(m[1]) > 0 && Number(m[2] ?? m[1]) <= 65535 && Number(m[2] ?? m[1]) >= Number(m[1]) }

const rate = (n: number, unit: string, step = 1000) => {
  const names = ["", "k", "M", "G", "T"]
  let i = 0
  while (n >= step && i < 4) { n /= step; i++ }
  return `${n >= 100 || i === 0 ? Math.round(n).toLocaleString("ja-JP") : n.toFixed(1)} ${names[i]}${unit}`
}
export const formatSpeed = (bps: number) => rate(bps, "bps").replace(".0 ", " ")
export const formatBytes = (n: number) => rate(n, "B", 1024)
/** マイクロ秒を、ミリ秒の文字にする */
export const formatMs = (us: number) => (us < 100_000 ? (us / 1000).toFixed(us < 10_000 ? 2 : 1) : Math.round(us / 1000).toLocaleString("ja-JP"))
export function formatSpan(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}秒`
  if (s < 3600) return `${Math.floor(s / 60)}分${s % 60 ? `${s % 60}秒` : ""}`
  if (s < 86400) return `${Math.floor(s / 3600)}時間${Math.floor((s % 3600) / 60)}分`
  return `${Math.floor(s / 86400)}日${Math.floor((s % 86400) / 3600)}時間`
}

export const configOf = (n: Nic): IpConfig => n.config ?? { dhcp: true, addresses: [], gateways: [], dnsAuto: true, dns: [] }
export const mainIp = (n?: Nic) => n?.addresses[0]?.ip
/** その NIC で今すぐ通信できない理由 */
export const nicTrouble = (n?: Nic) => (!n ? "NICを選択してください" : !n.up ? `「${n.name}」がつながっていません` : !n.addresses.length ? `「${n.name}」にIPアドレスがありません` : undefined)
/** 設定を1行で */
export const describe = (c: IpConfig) => (c.dhcp ? `DHCP${c.dnsAuto ? "" : `、DNS ${c.dns.join("、") || "なし"}`}` : c.addresses.map((a) => `${a.ip}/${a.prefix}`).join("、"))

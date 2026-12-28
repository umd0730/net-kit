// 台帳の CSV。見出しの名前で列を見分け、設備と機器名が同じ行は上書きする
import { toHalfWidth } from "@ui/lib/input"
import type { Device, Ledger } from "./api"
import { cleanMac, isIp, isMac } from "./net"
import { NO_GROUP, newId } from "./store"

export type Key = Exclude<keyof Device, "id">
export const FIELDS: [Key, string, string[]][] = [
  ["group", "設備", ["グループ", "設備名", "ライン", "group"]], ["name", "機器名", ["名称", "機器", "名前", "name", "device"]], ["ip", "IPアドレス", ["ip", "ipaddress", "ipv4"]], ["mac", "MACアドレス", ["mac", "macaddress"]],
  ["maker", "メーカー", ["メーカ", "製造元", "maker", "vendor"]], ["model", "型式", ["型番", "形式", "model"]], ["place", "設置場所", ["場所", "設置", "location"]], ["note", "備考", ["メモ", "note", "remarks"]],
]
const plain = (s: string) => toHalfWidth(s).toLowerCase().replace(/[\s_-]/g, "")
export interface Import { next: Ledger; added: number; updated: number; same: number; problems: { line: number; text: string }[] }

export function readLedger(rows: string[][], now: Ledger): Import | string {
  const head = rows[0]?.map(plain) ?? [], at = new Map<Key, number>()
  for (const [key, label, others] of FIELDS) { const i = head.findIndex((h) => [label, ...others].some((n) => plain(n) === h)); if (i >= 0) at.set(key, i) }
  if (!at.has("name") && !at.has("ip")) return "1行目に「機器名」か「IPアドレス」の見出しがありません"
  const devices = [...now.devices], groups = [...now.groups], problems: Import["problems"] = []
  const index = new Map(devices.map((d, i) => [`${d.group}\n${d.name}`, i])), touched = new Set<number>()
  let added = 0, updated = 0, same = 0
  rows.slice(1).forEach((row, n) => {
    if (row.every((c) => !c.trim())) return
    const line = n + 2, read: Partial<Record<Key, string>> = {}
    for (const [key, i] of at) read[key] = (row[i] ?? "").trim()
    if (read.ip) read.ip = toHalfWidth(read.ip)
    if (read.mac) read.mac = cleanMac(read.mac)
    if (at.has("group")) read.group ||= NO_GROUP
    read.name ||= read.ip
    if (!read.name) { problems.push({ line, text: "機器名とIPアドレスがないため、取り込みません" }); return }
    if (read.ip && !isIp(read.ip)) problems.push({ line, text: `IPアドレス「${read.ip}」が正しくありません。そのまま取り込みます` })
    if (read.mac && !isMac(read.mac)) problems.push({ line, text: `MACアドレス「${read.mac}」が正しくありません。そのまま取り込みます` })
    const group = read.group ?? devices.find((d) => d.name === read.name)?.group ?? NO_GROUP, key = `${group}\n${read.name}`, i = index.get(key)
    if (!groups.includes(group)) groups.push(group)
    if (i === undefined) { index.set(key, devices.length); touched.add(devices.length); devices.push({ id: newId(), ip: "", mac: "", maker: "", model: "", place: "", note: "", ...read, name: read.name, group }); added++; return }
    if (touched.has(i)) problems.push({ line, text: `「${group}」の「${read.name}」が2回あります。後の行を使います` })
    // 空欄で、台帳にある値を消さない
    const next = { ...devices[i], ...Object.fromEntries(Object.entries(read).filter(([, v]) => v)), group }
    if (FIELDS.every(([k]) => next[k] === devices[i][k])) { if (!touched.has(i)) same++ }
    else { if (!touched.has(i)) updated++; devices[i] = next }
    touched.add(i)
  })
  return { next: { groups, devices }, added, updated, same, problems }
}
export const writeLedger = (list: Device[]) => [FIELDS.map(([, label]) => label), ...list.map((d) => FIELDS.map(([k]) => d[k]))]

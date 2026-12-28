import { useCallback, useEffect, useRef, useState } from "react"
import { SlidersHorizontal } from "lucide-react"
import { Button } from "@ui/button"
import { Details } from "@ui/details"
import { Grid, type Column } from "@ui/grid"
import { Inspector, Page, Section } from "@ui/layout/page"
import { Banner, EmptyMessage } from "@ui/message"
import { formatInt } from "@ui/lib/format"
import { useWidth } from "@ui/lib/hooks"
import type { Nic } from "../lib/api"
import { describe, formatBytes, formatSpeed, maskOf } from "../lib/net"
import { useApp } from "../lib/store"

interface Rate { in: number; out: number }
const KIND = { ethernet: "有線", wifi: "無線", other: "その他" }
const STATE = { ok: "使用中", checking: "重複を確認中", duplicate: "ほかの機器と重複", invalid: "使用できない" }
/** 2秒ごとの読み取りを、直近2分ぶん残す */
const KEEP = 60

/** NIC ごとの通信量。前の読み取りとの差から求める */
function useRates(nics: Nic[] | null) {
  const last = useRef<{ at: number; nics: Map<string, Nic> } | null>(null)
  const [rates, setRates] = useState<Map<string, Rate[]>>(new Map())
  useEffect(() => {
    if (!nics) return
    const at = performance.now(), before = last.current
    last.current = { at, nics: new Map(nics.map((n) => [n.guid, n])) }
    if (!before || at - before.at < 500) return
    const s = (at - before.at) / 1000
    setRates((m) => new Map(nics.map((n) => {
      const b = before.nics.get(n.guid)?.counters, c = n.counters
      const r = b ? { in: Math.max(0, c.inBytes - b.inBytes) * 8 / s, out: Math.max(0, c.outBytes - b.outBytes) * 8 / s } : { in: 0, out: 0 }
      return [n.guid, [...(m.get(n.guid) ?? []), r].slice(-KEEP)]
    })))
  }, [nics])
  return rates
}

function RateChart({ list }: { list: Rate[] }) {
  const [box, width] = useWidth<HTMLDivElement>(), h = 72, top = Math.max(10_000, ...list.flatMap((r) => [r.in, r.out]))
  const path = (key: keyof Rate) => list.map((r, i) => `${i ? "L" : "M"}${(width * (KEEP - list.length + i)) / (KEEP - 1)} ${h - 2 - (r[key] / top) * (h - 8)}`).join("")
  return (
    <div ref={box}>
      <p className="text-axis text-text-muted">{formatSpeed(top)}</p>
      <svg width={width} height={h} role="img" aria-label="直近2分の通信量" className="block border-b border-border-strong">
        <path d={path("out")} fill="none" strokeWidth="1.5" className="stroke-border-control" />
        <path d={path("in")} fill="none" strokeWidth="1.5" className="stroke-brand" />
      </svg>
      <div className="flex justify-between pt-1 text-axis text-text-muted"><span>2分前</span><span className="flex gap-3"><span className="text-brand">受信</span><span>送信</span></span><span>今</span></div>
    </div>
  )
}

export function NicScreen() {
  const { nics, nicError, refreshNics, nic, setNic } = useApp(), rates = useRates(nics)
  const [openId, setOpen] = useState<string | null>(null), [keys, setKeys] = useState<string[]>([])
  const keep = useCallback((next: string[]) => setKeys((old) => (old.join() === next.join() ? old : next)), [])
  const list = nics ?? [], open = list.find((n) => n.guid === openId)
  const errors = (n: Nic) => n.counters.inErrors + n.counters.outErrors, lost = (n: Nic) => n.counters.inDiscards + n.counters.outDiscards
  const rate = (n: Nic, k: keyof Rate) => rates.get(n.guid)?.at(-1)?.[k] ?? 0
  const speed = (n: Nic, k: keyof Rate) => (!n.up ? "" : rates.has(n.guid) ? formatSpeed(rate(n, k)) : "測定中")
  const columns: Column<Nic>[] = [
    { key: "name", header: "NIC", width: 216, main: true, value: (n) => n.name },
    { key: "up", header: "接続", width: 96, value: (n) => n.up, render: (n) => (n.up ? "接続中" : <span className="text-text-muted">切断</span>) },
    { key: "ip", header: "IPアドレス", width: 176, value: (n) => n.addresses[0]?.ip ?? "", render: (n) => { const a = n.addresses[0]; return !a ? <span className="text-text-muted">なし</span> : <span className={a.state === "duplicate" ? "text-danger" : ""}>{a.ip}/{a.prefix}{n.addresses.length > 1 && ` ほか${n.addresses.length - 1}`}</span> } },
    { key: "how", header: "割り当て", width: 88, value: (n) => (n.config ? (n.config.dhcp ? "DHCP" : "固定") : "不明") },
    { key: "errors", header: "エラー", width: 88, type: "number", value: errors, render: (n) => <span className={errors(n) ? "text-danger" : ""}>{formatInt(errors(n))}</span> },
    { key: "lost", header: "破棄", width: 80, type: "number", value: lost, render: (n) => <span className={lost(n) ? "text-warning" : ""}>{formatInt(lost(n))}</span> },
    { key: "speed", header: "リンク速度", width: 104, type: "number", value: (n) => n.speedIn, text: (n) => (n.up ? formatSpeed(n.speedIn) : "") },
    { key: "in", header: "受信速度", width: 112, type: "number", value: (n) => rate(n, "in"), text: (n) => speed(n, "in") },
    { key: "out", header: "送信速度", width: 112, type: "number", value: (n) => rate(n, "out"), text: (n) => speed(n, "out") },
    { key: "mac", header: "MACアドレス", width: 176, value: (n) => n.mac },
  ]
  const step = (d: 1 | -1) => { const i = keys.indexOf(openId ?? ""); setOpen(keys[(i + d + keys.length) % keys.length]) }
  return (
    <Page title="ネットワーク情報">
      <div className="flex min-w-0 flex-1 flex-col">
        {nicError && nics && <Banner tone="danger">最新の状態を読み取れません。{nicError}</Banner>}
        <Grid id="nic" label="NICの一覧" columns={columns} rows={list} rowKey={(n) => n.guid} rowName={(n) => n.name} openKey={openId} onOpen={(n) => setOpen(n.guid)} onOrder={keep}
          loading={!nics && !nicError} error={!nics && nicError ? { message: nicError, onRetry: () => void refreshNics() } : undefined} empty={<EmptyMessage>使えるNICがありません</EmptyMessage>} />
      </div>
      {open && (
        <Inspector title={open.name} onClose={() => setOpen(null)} onStep={step}>
          <div className="flex flex-col gap-6 p-4">
            <div className="flex gap-2">
              <Button onClick={() => { location.hash = `ip.${open.guid}` }}><SlidersHorizontal aria-hidden />IP設定を開く</Button>
              <Button disabled={open === nic} onClick={() => setNic(open.guid)}>{open === nic ? "調査に使用中" : "調査に使う"}</Button>
            </div>
            <Section title="通信量">
              <RateChart list={rates.get(open.guid) ?? []} />
              <Details items={[
                { name: "受信", value: speed(open, "in") || "切断" }, { name: "受信の累計", value: `${formatBytes(open.counters.inBytes)}、${formatInt(open.counters.inPackets)}パケット` },
                { name: "送信", value: speed(open, "out") || "切断" }, { name: "送信の累計", value: `${formatBytes(open.counters.outBytes)}、${formatInt(open.counters.outPackets)}パケット` },
                { name: "エラー", value: `受信 ${formatInt(open.counters.inErrors)}、送信 ${formatInt(open.counters.outErrors)}` }, { name: "破棄", value: `受信 ${formatInt(open.counters.inDiscards)}、送信 ${formatInt(open.counters.outDiscards)}` },
              ]} />
            </Section>
            <Section title="IP設定">
              <Details items={[
                ...open.addresses.map((a, i) => ({ name: i ? "追加のアドレス" : "IPアドレス", value: `${a.ip}${a.state === "ok" ? "" : `（${STATE[a.state]}）`}`, copy: a.ip })),
                ...(open.addresses[0] ? [{ name: "サブネットマスク", value: maskOf(open.addresses[0].prefix) }] : []),
                { name: "ゲートウェイ", value: open.gateways.join("、") || "なし" }, { name: "DNS", value: open.dns.join("、") || "なし" },
                { name: "保存された設定", value: open.config ? describe(open.config) : "読み取れません" }, ...(open.dhcpServer ? [{ name: "DHCPサーバー", value: open.dhcpServer }] : []),
              ]} />
            </Section>
            <Section title="NIC">
              <Details items={[
                { name: "製品名", value: open.description }, { name: "MACアドレス", value: open.mac || "なし", ...(open.mac && { copy: open.mac }) }, { name: "種類", value: `${KIND[open.kind]}${open.physical ? "" : "（仮想）"}` },
                { name: "リンク速度", value: !open.up ? "切断" : open.speedIn === open.speedOut ? formatSpeed(open.speedIn) : `受信 ${formatSpeed(open.speedIn)}、送信 ${formatSpeed(open.speedOut)}` }, { name: "MTU", value: `${formatInt(open.mtu)} バイト` },
              ]} />
            </Section>
          </div>
        </Inspector>
      )}
    </Page>
  )
}

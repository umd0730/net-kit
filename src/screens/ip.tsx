import { useEffect, useMemo, useState } from "react"
import { History, Plus, RotateCcw, Save, Trash2, X } from "lucide-react"
import { Button, IconButton } from "@ui/button"
import { Combobox } from "@ui/combobox"
import { Dialog } from "@ui/dialog"
import { Field, FieldGrid } from "@ui/field"
import { Input } from "@ui/input"
import { Page, Tabs } from "@ui/layout/page"
import { Banner, EmptyMessage, LoadingMessage } from "@ui/message"
import { Segmented } from "@ui/segmented"
import { Select } from "@ui/select"
import { useToast } from "@ui/toast"
import { formatDate, formatTime } from "@ui/lib/format"
import { useHistory, useRoute } from "@ui/lib/hooks"
import { toHalfWidth } from "@ui/lib/input"
import { cn } from "@ui/lib/utils"
import { call, failure, type IpChange, type IpConfig, type Nic, type Profile } from "../lib/api"
import { cidr, configOf, describe, isIp, mainIp, maskOf, prefixOf, sameSubnet } from "../lib/net"
import { NO_GROUP, Shared, useActs, useApp, useShared } from "../lib/store"

const book = new Shared<{ profiles: Profile[]; changes: IpChange[] }>({ profiles: [], changes: [] })
const load = () => Promise.all([call<Profile[]>("profiles"), call<IpChange[]>("ip_changes")]).then(([profiles, changes]) => book.set({ profiles, changes }), () => {})
const keep = (p: Profile) => void call("profile_save", { profile: p }).then(load)

/** 入力中の設定。打っている途中の文字をそのまま持つ */
interface Draft { dhcp: boolean; rows: { ip: string; mask: string }[]; gateway: string; dnsAuto: boolean; dns: [string, string] }
const draftOf = (c: IpConfig): Draft => ({ dhcp: c.dhcp, rows: c.addresses.length ? c.addresses.map((a) => ({ ip: a.ip, mask: maskOf(a.prefix) })) : [{ ip: "", mask: "255.255.255.0" }], gateway: c.gateways[0] ?? "", dnsAuto: c.dhcp && c.dnsAuto, dns: [c.dns[0] ?? "", c.dns[1] ?? ""] })
const FORM = "例 192.168.0.10"
const EMPTY = "IPアドレスを入力してください"
interface Errors { rows: { ip?: string; mask?: string }[]; gateway?: string; dns: (string | undefined)[] }
function check(d: Draft): { config: IpConfig; errors: Errors; ok: boolean } {
  const rows = d.dhcp ? [] : d.rows.map((r) => ({ ip: toHalfWidth(r.ip), prefix: prefixOf(r.mask) }))
  const errors: Errors = { rows: rows.map((r, i) => {
    const p = r.prefix, n = isIp(r.ip) && p ? r.ip.split(".").reduce((a, x) => a * 256 + Number(x), 0) % 2 ** (32 - p) : 1
    return {
      ip: !r.ip ? EMPTY : !isIp(r.ip) ? FORM : /^(?:0|127|22[4-9]|2[3-5]\d)\./.test(r.ip) ? "使えないアドレスです" : rows.findIndex((x) => x.ip === r.ip) < i ? "上と同じアドレスです" : p && p < 31 && (n === 0 || n === 2 ** (32 - p) - 1) ? "機器には使えない番号です" : undefined,
      mask: p ? undefined : "例 255.255.255.0",
    }
  }), dns: [undefined, undefined] }
  const gateway = d.dhcp ? "" : toHalfWidth(d.gateway), dns = d.dnsAuto && d.dhcp ? [] : d.dns.map(toHalfWidth)
  if (gateway) errors.gateway = !isIp(gateway) ? FORM : rows.every((r) => !r.prefix || !isIp(r.ip) || !sameSubnet(r.ip, gateway, r.prefix)) ? "IPアドレスと別のネットワークです" : rows.some((r) => r.ip === gateway) ? "このPCのIPアドレスと同じです" : undefined
  errors.dns = dns.map((x, i) => (x && !isIp(x) ? FORM : i === 0 && !x && dns[1] ? "優先を先に入力してください" : undefined))
  const ok = errors.rows.every((r) => !r.ip && !r.mask) && !errors.gateway && errors.dns.every((e) => !e)
  return { ok, errors, config: { dhcp: d.dhcp, addresses: rows.map((r) => ({ ip: r.ip, prefix: r.prefix ?? 24 })), gateways: gateway ? [gateway] : [], dnsAuto: d.dhcp && d.dnsAuto, dns: dns.filter(Boolean) } }
}
const lines = (c: IpConfig, nic?: Nic): [string, string][] => {
  // 今の設定が自動なら、割り当てられている値を出す
  const list = c.dhcp ? nic?.addresses ?? [] : c.addresses, auto = c.dhcp ? "自動で取得" : "なし"
  return [
    ["割り当て", c.dhcp ? "自動（DHCP）" : "固定"], ["IPアドレス", list.map((a) => a.ip).join("、") || auto], ["サブネットマスク", [...new Set(list.map((a) => maskOf(a.prefix)))].join("、") || auto],
    ["ゲートウェイ", (c.dhcp ? nic?.gateways ?? [] : c.gateways).join("、") || auto], ["DNS", (c.dnsAuto ? nic?.dns ?? [] : c.dns).join("、") || (c.dnsAuto ? "自動で取得" : "なし")],
  ]
}
const same = (a: IpConfig, b: IpConfig) => JSON.stringify([a.dhcp, a.addresses, a.gateways, a.dnsAuto, a.dns]) === JSON.stringify([b.dhcp, b.addresses, b.gateways, b.dnsAuto, b.dns])

function ProfileDialog({ first, groups, onClose, onSave }: { first: Omit<Profile, "id">; groups: string[]; onClose: () => void; onSave: (p: Omit<Profile, "id">) => void }) {
  const [p, setP] = useState(first), [tried, setTried] = useState(false)
  return (
    <Dialog open onOpenChange={onClose} title="設定を登録" footer={<><Button onClick={onClose}>キャンセル</Button><Button variant="primary" onClick={() => { setTried(true); if (p.name.trim()) onSave({ ...p, name: p.name.trim() }) }}>登録</Button></>}>
      <div className="flex flex-col gap-1">
        <Field label="名前" error={tried && !p.name.trim() ? "名前を入力してください" : undefined}>{(f) => <Input {...f} value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} />}</Field>
        <Field label="設備">{(f) => <Combobox {...f} value={p.group || NO_GROUP} onChange={(g) => setP({ ...p, group: g === NO_GROUP ? "" : g ?? "" })} options={[...new Set([NO_GROUP, ...groups])].map((g) => ({ value: g, label: g }))} />}</Field>
        <p className="text-text-muted">{describe(p.config)}{p.config.gateways.length > 0 && `、ゲートウェイ ${p.config.gateways[0]}`}</p>
      </div>
    </Dialog>
  )
}

export function IpScreen() {
  const app = useApp(), { nics, ledger, byIp, watches } = app, [, target] = useRoute(), toast = useToast()
  const [chosen, setChosen] = useState<string | null>(target && decodeURIComponent(target)), nic = nics?.find((n) => n.guid === chosen) ?? (chosen ? undefined : app.nic)
  const [side, setSide] = useState<"profiles" | "history">("profiles"), { profiles, changes } = useShared(book)
  const [sure, setSure] = useState(false), [busy, setBusy] = useState(false), [problem, setProblem] = useState<string | null>(null), [saving, setSaving] = useState(false)
  useEffect(() => void load(), [])
  // 入力は NIC ごとに持ち、画面を離れても残す。Ctrl+Z で戻せる
  const drafts = useHistory<Record<string, { draft: Draft; label: string } | undefined>>({}, { keep: "ip-drafts", shortcuts: false }), did = useActs("ip", drafts), entry = drafts.value[nic?.guid ?? ""], draft = entry?.draft ?? null, label = entry?.label ?? ""
  const put = (guid: string, next?: { draft: Draft; label: string }, tag: string | null = null) => drafts.set((v) => ({ ...v, [guid]: next }), tag)
  /** 打っている途中の欄。誤りは欄を離れてから出す */
  const [typing, setTyping] = useState(""), watch = (key: string) => ({ onFocus: () => setTyping(key), onBlur: () => { setTyping(""); drafts.seal() } }), complain = (key: string, e?: string) => (draft && typing !== key ? e : undefined)
  // 選んだ NIC を固定する。後からつながった NIC に対象が移らないようにする
  useEffect(() => { if (!chosen && nic) setChosen(nic.guid) }, [chosen, nic])
  useEffect(() => { if (target) setChosen(decodeURIComponent(target)) }, [target])

  const now = nic && configOf(nic), form = draft ?? (now && draftOf(now)), checked = useMemo(() => form && check(form), [form])
  const changed = !!draft && !!now && !!checked && !same(checked.config, now)
  const pick = (guid: string) => { setChosen(guid); setProblem(null) }
  const fill = (c: IpConfig, name: string, guid = nic!.guid) => { put(guid, { draft: draftOf(c), label: name }); setProblem(null) }
  const edit = (p: Partial<Draft>) => put(nic!.guid, { draft: { ...form!, ...p }, label: "" }, typing || null)
  const apply = async () => {
    setBusy(true); setProblem(null)
    try {
      app.setNics(await call<Nic[]>("ip_apply", { guid: nic!.guid, config: checked!.config, label }))
      setSure(false); put(nic!.guid)
      toast(`「${nic!.name}」のIP設定を適用しました`, { label: "前の設定を入力欄に戻す", onClick: () => fill(now!, "前の設定") })
    } catch (e) { setProblem(failure(e).message); void app.refreshNics() }
    setBusy(false); void load()
  }
  const register = async (p: Omit<Profile, "id">) => {
    const old = profiles.find((x) => x.name === p.name && x.group === p.group)
    try { await call("profile_save", { profile: { ...p, id: old?.id ?? 0 } }); setSaving(false); void load(); if (old) toast(`「${p.name}」を上書きしました`, did(() => keep(old), () => keep({ ...p, id: old.id }))); else toast(`「${p.name}」を登録しました`) } catch (e) { toast(failure(e).message) }
  }
  const drop = async (p: Profile) => {
    try { await call("profile_remove", { id: p.id }); void load(); toast(`「${p.name}」を削除しました`, did(() => keep({ ...p, id: 0 }))) } catch (e) { toast(failure(e).message) }
  }

  const config = checked?.config, first = config?.addresses[0]
  const warnings = !nic || !config ? [] : [
    ...config.addresses.flatMap((a) => { const d = byIp.get(a.ip); return d ? [`${a.ip} は、台帳の「${d.name}」と同じIPアドレスです`] : [] }),
    ...(first ? (nics ?? []).filter((n) => n !== nic && n.up && n.addresses.some((a) => cidr(a.ip, a.prefix) === cidr(first.ip, first.prefix))).map((n) => `「${n.name}」も同じネットワークです。通信がどちらを通るか決まりません`) : []),
    ...(watches.some((w) => w.watch.enabled && w.watch.nic === nic.guid) ? [`このNICで監視中の${watches.filter((w) => w.watch.enabled && w.watch.nic === nic.guid).length}件が、途切れる恐れがあります`] : []),
    ...(nic.kind === "wifi" ? ["無線のNICです。つながっているネットワークから切れる恐れがあります"] : []),
  ]
  const groups = [...new Set([...ledger.value.groups, ...profiles.map((p) => p.group || NO_GROUP)])].filter((g) => profiles.some((p) => (p.group || NO_GROUP) === g))
  const item = "flex w-full min-w-0 flex-col rounded-control px-2 py-1 text-left hover:bg-hover"
  const before = now ? lines(now, nic) : [], after = config ? lines(config) : []
  return (
    <Page title="IP設定" actions={<><Button disabled={!checked?.ok} onClick={() => setSaving(true)}><Save aria-hidden />設定を登録</Button><Button variant="primary" disabledReason={!nic ? "NICを選択してください" : !changed ? "今の設定と同じです" : !checked?.ok ? (checked?.errors.rows.some((r) => r.ip === EMPTY) ? EMPTY : "赤い項目を直してください") : undefined} onClick={() => { setProblem(null); setSure(true) }}>IP設定を適用</Button></>}>
      <div className="flex min-w-0 flex-1 flex-col overflow-y-auto">
        <div className="flex flex-wrap items-center gap-4 border-b border-border px-6 py-3">
          <span className="font-bold">設定するNIC</span>
          <div className="w-field-lg"><Select aria-label="設定するNIC" loading={!nics} value={nic?.guid ?? ""} onChange={pick} options={(nics ?? []).map((n) => ({ value: n.guid, label: `${n.name}（${n.up ? mainIp(n) ?? "IPアドレスなし" : "切断"}）` }))} /></div>
          {nic && <p className="text-text-muted">{nic.description}　{nic.mac}</p>}
        </div>
        {nic && !nic.config && <Banner tone="danger">今の設定を読み取れません。元に戻せないため、適用はできません</Banner>}
        {!nics ? <LoadingMessage /> : !nic || !form || !checked ? <EmptyMessage>選んだNICが見つかりません。NICを選び直してください</EmptyMessage> : (
          <div className="flex flex-wrap gap-8 p-6">
            <section aria-label="現在の設定" className="w-pane shrink-0">
              <h3 className="flex h-control items-center font-bold">現在の設定</h3>
              <dl>{before.map(([k, v]) => <div key={k} className="border-b border-border py-2"><dt className="text-text-muted">{k}</dt><dd>{v}</dd></div>)}</dl>
            </section>
            <section aria-label="新しい設定" className="min-w-field-lg max-w-dialog flex-1">
              <div className="flex h-control items-center justify-between"><h3 className="font-bold">新しい設定{label && <span className="font-normal text-text-muted">　{label}</span>}</h3>{changed && <Button variant="quiet" onClick={() => put(nic.guid)}><RotateCcw aria-hidden />現在の設定に戻す</Button>}</div>
              <div className="flex flex-col gap-1 pt-2">
                <Segmented label="割り当て" className="mb-2 self-start" value={form.dhcp ? "dhcp" : "fixed"} onChange={(v) => edit({ dhcp: v === "dhcp", dnsAuto: v === "dhcp" })} options={[{ value: "fixed", label: "固定" }, { value: "dhcp", label: "自動（DHCP）" }]} />
                {!form.dhcp && <>
                  {form.rows.map((r, i) => {
                    const set = (p: Partial<typeof r>) => edit({ rows: form.rows.map((x, k) => (k === i ? { ...x, ...p } : x)) }), e = checked.errors.rows[i], [a, m] = [`ip${i}`, `mask${i}`]
                    return (
                      <div key={i} className="flex items-start gap-2">
                        <Field className="flex-1" label={i ? "追加のIPアドレス" : "IPアドレス"} error={complain(a, e?.ip === EMPTY ? undefined : e?.ip)}>{(p) => <Input {...p} {...watch(a)} value={r.ip} onChange={(x) => set({ ip: x.target.value })} />}</Field>
                        <Field className="flex-1" label="サブネットマスク" error={complain(m, e?.mask)}>{(p) => <Input {...p} onFocus={() => setTyping(m)} value={r.mask} onChange={(x) => set({ mask: x.target.value })} onBlur={() => { setTyping(""); const n = prefixOf(r.mask); if (n && r.mask !== maskOf(n)) set({ mask: maskOf(n) }) }} />}</Field>
                        {form.rows.length > 1 && <span className="w-control pt-6">{i > 0 && <IconButton label="このアドレスを削除" onClick={() => edit({ rows: form.rows.filter((_, k) => k !== i) })}><X aria-hidden /></IconButton>}</span>}
                      </div>
                    )
                  })}
                  <Button className="mb-2 self-start" onClick={() => edit({ rows: [...form.rows, { ip: "", mask: form.rows.at(-1)!.mask }] })}><Plus aria-hidden />IPアドレスを追加</Button>
                  <Field label="ゲートウェイ（なければ空欄）" error={complain("gateway", checked.errors.gateway)}>{(p) => <Input {...p} {...watch("gateway")} value={form.gateway} onChange={(e) => edit({ gateway: e.target.value })} />}</Field>
                </>}
                {form.dhcp && <div className="pt-4"><Segmented label="DNSの割り当て" className="w-field-lg" value={form.dnsAuto ? "auto" : "fixed"} onChange={(v) => edit({ dnsAuto: v === "auto" })} options={[{ value: "auto", label: "DNSも自動" }, { value: "fixed", label: "DNSだけ指定" }]} /></div>}
                {!(form.dhcp && form.dnsAuto) && <FieldGrid columns={2} className="mb-0">
                  {([0, 1] as const).map((i) => <Field key={i} label={i ? "代替DNS" : "優先DNS"} error={complain(`dns${i}`, checked.errors.dns[i])}>{(p) => <Input {...p} {...watch(`dns${i}`)} value={form.dns[i]} onChange={(e) => edit({ dns: i ? [form.dns[0], e.target.value] : [e.target.value, form.dns[1]] })} />}</Field>)}
                </FieldGrid>}
              </div>
            </section>
          </div>
        )}
      </div>
      <aside aria-label="登録した設定と履歴" className="flex w-pane shrink-0 flex-col border-l border-border">
        <div className="flex h-bar shrink-0 items-center border-b border-border px-2"><Tabs label="設定の一覧" value={side} onChange={setSide} options={[{ value: "profiles", label: "登録した設定" }, { value: "history", label: "変更の履歴" }]} /></div>
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {side === "profiles" ? (profiles.length ? groups.map((g) => (
            <section key={g} className="pb-3"><h3 className="px-2 pb-1 text-text-muted">{g}</h3>
              {profiles.filter((p) => (p.group || NO_GROUP) === g).map((p) => (
                <div key={p.id} className="flex items-center">
                  {/* ui-original: 名前と設定の中身を2行で見せ、行全体を押して入力欄に移すため */}
                  <button type="button" disabled={!nic} onClick={() => fill(p.config, p.name)} className={cn(item, label === p.name && "bg-selected")}><span className="truncate" title={p.name}>{p.name}</span><span className="truncate text-text-muted">{describe(p.config)}</span></button>
                  <IconButton label={`${p.name}を削除`} onClick={() => void drop(p)}><Trash2 aria-hidden /></IconButton>
                </div>
              ))}
            </section>
          )) : <EmptyMessage>設備ごとの設定を登録しておくと、ここから呼び出せます</EmptyMessage>)
            : changes.length ? changes.map((c) => (
              <div key={c.id} className="flex flex-col border-b border-border px-2 py-2">
                <span className="flex justify-between gap-2"><span>{formatDate(new Date(c.at))} {formatTime(new Date(c.at))}</span><span className="truncate text-text-muted">{c.nicName}</span></span>
                <span className="text-text-muted">{describe(c.before)} → {describe(c.after)}</span>
                <Button variant="quiet" className="self-start px-0" disabledReason={nics?.some((n) => n.guid === c.nic) ? undefined : "このNICが見つかりません"} onClick={() => { setChosen(c.nic); fill(c.before, `${formatDate(new Date(c.at))} ${formatTime(new Date(c.at))} より前の設定`, c.nic) }}><History aria-hidden />{describe(c.before)} を呼び出す</Button>
              </div>
            )) : <EmptyMessage>IP設定を適用すると、前の設定がここに残ります</EmptyMessage>}
        </div>
      </aside>
      <Dialog open={sure && !!nic} onOpenChange={(o) => !busy && setSure(o)} title={`「${nic?.name}」のIP設定を適用`} footer={<><Button disabled={busy} onClick={() => setSure(false)}>キャンセル</Button><Button variant="primary" loading={busy} onClick={() => void apply()}>「{nic?.name}」に適用</Button></>}>
        <div className="flex flex-col gap-4">
          <p className="text-text-muted">{nic?.description}<br />{nic?.mac}</p>
          <table className="w-full text-left"><thead><tr className="border-b border-border-strong text-text-muted"><th className="py-1 font-normal">項目</th><th className="font-normal">現在</th><th className="font-normal">適用後</th></tr></thead>
            <tbody>{after.map(([k, v], i) => <tr key={k} className="border-b border-border"><td className="py-1 text-text-muted">{k}</td><td>{before[i]?.[1]}</td><td className={v !== before[i]?.[1] ? "font-bold" : ""}>{v}</td></tr>)}</tbody></table>
          {warnings.length > 0 && <ul className="text-warning">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
          {!app.info?.admin && <p className="text-text-muted">続けると、Windowsが管理者の許可を求めます</p>}
          {problem && <p role="alert" className="text-danger">{problem}</p>}
        </div>
      </Dialog>
      {saving && config && <ProfileDialog first={{ group: profiles.find((p) => p.name === label)?.group ?? "", name: profiles.some((p) => p.name === label) ? label : "", config }} groups={ledger.value.groups} onClose={() => setSaving(false)} onSave={(p) => void register(p)} />}
    </Page>
  )
}

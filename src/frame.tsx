// アプリの枠。左に、調査に使う NIC と画面の一覧を置く
import { Check, ChevronsUpDown, Monitor, Moon, Search, Sun } from "lucide-react"
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react"
import { Button, IconButton } from "@ui/button"
import { Dialog } from "@ui/dialog"
import { Kbd } from "@ui/kbd"
import { CommandPalette, type Command } from "@ui/layout/commands"
import { useIsWide, usePersistentState, useRoute, useShortcut, useThumb } from "@ui/lib/hooks"
import { cn } from "@ui/lib/utils"
import { Banner } from "@ui/message"
import { Menu, Popover } from "@ui/popover"
import { Tooltip } from "@ui/tooltip"
import { call, listen, type Nic } from "./lib/api"
import { formatSpeed, mainIp } from "./lib/net"
import { useRuns, type Runs } from "./lib/runs"
import { useApp, useShared } from "./lib/store"
import { arpRuns, duplicateRuns } from "./screens/arp"
import { captures } from "./screens/capture"
import { sessions } from "./screens/comm"
import { pingRuns } from "./screens/ping"
import { portRuns } from "./screens/ports"

export interface Screen { id: string; name: string; component: ComponentType; group: string; icon: ReactNode }
type Theme = "auto" | "light" | "dark"
const THEMES = [["auto", "端末に合わせる", Monitor], ["light", "明るい配色", Sun], ["dark", "暗い配色", Moon]] as const

const useRunning = <T,>(runs: Runs<T>) => useRuns(runs).list.filter((r) => r.state === "running").length
/** 画面ごとに、今動いている数 */
function useActivity(): Record<string, number> {
  const { watches } = useApp()
  return {
    ping: useRunning(pingRuns), ports: useRunning(portRuns), arp: useRunning(arpRuns), duplicate: useRunning(duplicateRuns),
    capture: useShared(captures).list.filter((c) => c.status?.running).length, comm: useShared(sessions).list.filter((s) => s.state !== "closed").length,
    monitor: watches.filter((w) => w.watch.enabled).length,
  }
}

const NicState = ({ nic }: { nic: Nic }) => <span className={cn("truncate", nic.up && nic.addresses.length ? "text-text-muted" : "text-danger")}>{!nic.up ? "切断" : mainIp(nic) ?? "IPアドレスなし"}</span>

/** 調査に使う NIC。どの画面でも左上に出し、いつでも切り替えられる */
function NicPicker({ small }: { small: boolean }) {
  const { nics, nic, setNic } = useApp(), [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen} trigger={
      // ui-original: 名前とIPアドレスを2行で出し、今どのNICで調べるかを常に見せるため
      <button type="button" aria-label={`調査に使うNIC ${nic?.name ?? "なし"}`} className={cn("press flex items-center gap-2 rounded-control border border-border-strong bg-surface text-left shadow-control hover:bg-hover", small ? "h-control w-control justify-center" : "w-full px-2 py-1")}>
        {!small && <span className="flex min-w-0 flex-1 flex-col"><span className="truncate font-bold">{nic?.name ?? (nics ? "NICがありません" : "読み込み中")}</span>{nic && <NicState nic={nic} />}</span>}
        <ChevronsUpDown className="size-4 shrink-0 text-text-muted" aria-hidden />
      </button>
    }>
      <div role="group" aria-label="調査に使うNIC" className="flex w-pane flex-col p-1">
        {(nics ?? []).map((n) => (
          // ui-original: 選ぶ前に、状態と速度を2行で見比べるため
          <button key={n.guid} type="button" aria-pressed={n === nic} onClick={() => { setNic(n.guid); setOpen(false) }} className="flex items-center gap-2 rounded-control px-2 py-1 text-left hover:bg-hover">
            <span className="flex min-w-0 flex-1 flex-col"><span className="truncate">{n.name}</span><span className="flex gap-3"><NicState nic={n} />{n.up && <span className="whitespace-nowrap text-text-muted">{formatSpeed(n.speedIn)}</span>}</span></span>
            {n === nic && <Check className="size-4 shrink-0" aria-hidden />}
          </button>
        ))}
      </div>
    </Popover>
  )
}

/** 監視や取得を続けたまま閉じようとしたときの確認 */
function CloseDialog({ screens }: { screens: Screen[] }) {
  const [open, setOpen] = useState(false), activity = useActivity(), kept = useShared(captures).list.filter((c) => !c.saved && (c.status?.packets ?? 0) > 0).length
  const running = screens.filter((s) => activity[s.id]), nothing = useRef(false)
  nothing.current = !running.length && !kept
  useEffect(() => listen("close-asked", () => { if (nothing.current) void call("quit"); else setOpen(true) }), [])
  return (
    <Dialog open={open} onOpenChange={setOpen} title="Net-Kitを終了" footer={<><Button onClick={() => setOpen(false)}>キャンセル</Button><Button variant="danger" onClick={() => void call("quit")}>止めて終了</Button></>}>
      <p>終了すると、次の処理が止まります。</p>
      <ul className="pt-2">
        {running.map((s) => <li key={s.id} className="flex justify-between border-b border-border py-2"><span>{s.name}</span><span>{activity[s.id]}件</span></li>)}
        {kept > 0 && <li className="flex justify-between border-b border-border py-2 text-danger"><span>保存していないキャプチャ（消えます）</span><span>{kept}件</span></li>}
      </ul>
      {activity.monitor > 0 && <p className="pt-3 text-text-muted">監視は、次に起動したときに続きから始まります。止まっている間の記録は残りません。</p>}
    </Dialog>
  )
}

export function Frame({ screens }: { screens: Screen[] }) {
  const [id] = useRoute(), wide = useIsWide(), small = !wide
  const { ledger, saveError, retrySave, storageError, watches, setNic, nics } = useApp()
  const [search, setSearch] = useState(false), [theme, setTheme] = usePersistentState<Theme>("theme", "auto")
  useEffect(() => { if (theme === "auto") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = theme }, [theme])
  useShortcut("mod+k", () => setSearch(true), { whileEditing: true })
  const current = screens.find((s) => s.id === id) ?? screens[0], Current = current.component
  const activity = useActivity(), down = watches.filter((w) => w.state === "down").length
  const [nav, thumb] = useThumb<HTMLElement>(current.id)
  const go = (hash: string) => () => { location.hash = hash }
  const commands: Command[] = [
    ...screens.map((s) => ({ id: s.id, name: s.name, icon: s.icon, kind: "画面", keywords: s.group, run: go(s.id) })),
    ...ledger.value.devices.map((d) => ({ id: d.id, name: d.name, kind: "機器", keywords: `${d.ip} ${d.mac} ${d.group} ${d.model}`, run: go(`ledger.${d.id}`) })),
    ...(nics ?? []).map((n) => ({ id: n.guid, name: `${n.name} で調べる`, kind: "NIC", run: () => setNic(n.guid) })),
  ]
  const Theme = THEMES.find(([v]) => v === theme)![2]

  const link = (s: Screen) => {
    const running = activity[s.id], bad = s.id === "monitor" && down > 0
    const a = (
      <a key={s.id} href={`#${s.id}`} data-thumb={s.id} aria-label={small ? s.name : undefined} aria-current={s === current ? "page" : undefined}
        className={cn("relative flex h-control items-center gap-2 whitespace-nowrap rounded-control transition-colors [&_svg]:size-4 [&_svg]:shrink-0", small ? "w-control justify-center" : "px-2", s === current ? "text-text" : "text-text-muted hover:bg-hover hover:text-text")}>
        {s.icon}{!small && <><span className="flex-1">{s.name}</span>{bad ? <span className="text-danger">断 {down}件</span> : running > 0 && <span>{s.id === "monitor" ? `${running}件` : "動作中"}</span>}</>}
        {small && bad && <span aria-hidden className="absolute right-0 top-0 size-2 rounded-full bg-danger" />}
      </a>
    )
    return small ? <Tooltip key={s.id} label={bad ? `${s.name}（通信断 ${down}件）` : running ? `${s.name}（動作中）` : s.name}>{a}</Tooltip> : a
  }
  return (
    <div className="flex h-dvh flex-col">
      {saveError && <Banner tone="danger" action={<Button onClick={() => void retrySave()}>もう一度保存</Button>}>台帳を保存できていません。{saveError}</Banner>}
      {storageError && <Banner tone="danger">監視の結果を保存できていません。{storageError}</Banner>}
      <div className="flex min-h-0 flex-1">
        <div className={cn("flex shrink-0 flex-col gap-2 p-2", small ? "w-rail items-center" : "w-nav")}>
          <NicPicker small={small} />
          <nav ref={nav} aria-label="画面" className="relative flex min-h-0 flex-1 flex-col gap-px overflow-y-auto">
            {thumb && <span aria-hidden style={thumb} className="thumb rounded-control border border-border bg-surface shadow-control" />}
            {[...new Set(screens.map((s) => s.group))].map((g) => (
              <div key={g} role="group" aria-label={g} className="flex flex-col gap-px pt-3">
                {!small && <p className="px-2 pb-1 text-text-muted">{g}</p>}
                {screens.filter((s) => s.group === g).map(link)}
              </div>
            ))}
          </nav>
          <div className={cn("flex gap-1", small && "flex-col")}>
            {small ? <IconButton label="検索" keys="mod+k" onClick={() => setSearch(true)}><Search aria-hidden /></IconButton> : <Button variant="quiet" className="flex-1 justify-start gap-2 px-2 text-text-muted" onClick={() => setSearch(true)}><Search aria-hidden />検索<span className="ml-auto"><Kbd keys="mod+k" /></span></Button>}
            <Menu trigger={<Button variant="quiet" size="icon" aria-label="配色"><Theme aria-hidden /></Button>} items={THEMES.map(([v, label, Icon]) => ({ label, icon: <Icon aria-hidden />, checked: theme === v, onSelect: () => setTheme(v) }))} />
          </div>
        </div>
        <Current key={current.id} />
      </div>
      <CommandPalette open={search} onOpenChange={setSearch} commands={commands} />
      <CloseDialog screens={screens} />
    </div>
  )
}

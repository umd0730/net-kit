import { ArrowUpRight, ChevronsUpDown, Keyboard, Monitor, Moon, PanelLeft, Search, Sun } from "lucide-react"
import { useEffect, useState, type ComponentType, type ReactNode } from "react"
import { useIsWide, usePersistentState, useRoute, useShortcut, useThumb } from "@ui/lib/hooks"
import { cn } from "@ui/lib/utils"
import { IconButton } from "../button"
import { Dialog } from "../dialog"
import { Kbd } from "../kbd"
import { Menu } from "../popover"
import { Tooltip } from "../tooltip"
import { CommandPalette, type Command } from "./commands"

export interface PageDef {
  id: string
  name: string
  icon: ReactNode
  component: ComponentType
  /** 現場の画面。ナビを出さず、画面全体に表示する */
  field?: boolean
}
export interface AppDef { id: string; name: string; icon: ReactNode; pages: PageDef[] }
export interface Destination { hash: string; name: string; kind: string; icon?: ReactNode; keywords?: string }
type Theme = "auto" | "light" | "dark"

const shortcuts: [string, [string, string][]][] = [
  ["どの画面でも", [["mod+k", "検索と操作"], ["mod+b", "ナビを折りたたむ"], ["f", "絞り込み"], ["mod+z", "元に戻す"], ["mod+shift+z", "やり直す"], ["mod+s", "保存"], ["?", "この一覧"]]],
  ["表", [["enter", "編集する、確定して下へ"], ["space", "詳細を開く"], ["shift+space", "行を選ぶ"], ["mod+c", "範囲をコピー（Excelに貼り付け可）"], ["mod+d", "上のセルの値で埋める"], ["mod+enter", "範囲のすべてに入力"], ["alt+↑↓", "行を移動"]]],
  ["時間軸", [["+", "拡大"], ["-", "縮小"], ["0", "現在に戻る"]]],
]

export function Shell({ apps, records }: { apps: AppDef[]; records: Destination[] }) {
  const [id] = useRoute()
  const wide = useIsWide()
  const [folded, setFolded] = usePersistentState("nav-folded", false)
  const [help, setHelp] = useState(false)
  const [search, setSearch] = useState(false)
  const [theme, setTheme] = usePersistentState<Theme>("theme", "auto")
  useEffect(() => {
    if (theme === "auto") delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = theme
  }, [theme])

  const app = apps.find((a) => a.pages.some((p) => p.id === id)) ?? apps[0]
  const page = app.pages.find((p) => p.id === id) ?? app.pages[0]
  const Current = page.component
  const field = !!page.field, small = folded || !wide

  useShortcut("mod+k", () => setSearch(true), { whileEditing: true, enabled: !field })
  useShortcut("mod+b", () => setFolded(!folded), { whileEditing: true, enabled: !field })
  useShortcut("?", () => setHelp(true), { enabled: !field })

  if (field) return <Current key={page.id} />

  const go = (hash: string) => () => { location.hash = hash }
  const commands: Command[] = [
    ...apps.flatMap((a) => a.pages.map((p) => ({ id: p.id, name: p.name, icon: p.icon, kind: "画面", keywords: a.name, run: go(p.id) }))),
    ...records.map((r) => ({ id: r.hash, name: r.name, kind: r.kind, icon: r.icon, keywords: r.keywords, run: go(r.hash) })),
    { id: "theme-light", name: "明るい配色にする", kind: "設定", icon: <Sun aria-hidden />, run: () => setTheme("light") },
    { id: "theme-dark", name: "暗い配色にする", kind: "設定", icon: <Moon aria-hidden />, run: () => setTheme("dark") },
    { id: "theme-auto", name: "配色を端末に合わせる", kind: "設定", icon: <Monitor aria-hidden />, run: () => setTheme("auto") },
  ]

  return (
    <div className="flex h-dvh">
      <div className={cn("flex shrink-0 flex-col gap-2 p-2", small ? "w-rail items-center" : "w-nav")}>
        <div className={cn("flex w-full items-center gap-1", small && "flex-col")}>
          <Menu
            trigger={
              <button type="button" aria-label={`アプリの切り替え ${app.name}`} className={cn("press flex h-control min-w-0 items-center gap-2 whitespace-nowrap rounded-control font-bold hover:bg-hover [&_svg]:size-4 [&_svg]:shrink-0", small ? "w-control justify-center" : "flex-1 px-2")}>
                {app.icon}{!small && <>{app.name}<ChevronsUpDown className="ml-auto text-text-muted" aria-hidden /></>}
              </button>
            }
            items={apps.map((a) => ({ label: a.name, icon: a.icon, checked: a === app, onSelect: go(a.pages[0].id) }))}
          />
        </div>
        {small ? <IconButton label="検索と操作" keys="mod+k" onClick={() => setSearch(true)}><Search aria-hidden /></IconButton> : (
          <button type="button" onClick={() => setSearch(true)} className="press flex h-control items-center gap-2 whitespace-nowrap rounded-control border border-border-strong bg-surface px-2 text-text-muted shadow-control hover:text-text">
            <Search className="size-4" aria-hidden />検索と操作<span className="ml-auto"><Kbd keys="mod+k" /></span>
          </button>
        )}
        <Pages key={app.id} app={app} current={page} small={small} />
        <div className={cn("mt-auto flex gap-1", small && "flex-col")}>
          {wide && <IconButton label={folded ? "ナビを広げる" : "ナビを折りたたむ"} keys="mod+b" onClick={() => setFolded(!folded)}><PanelLeft aria-hidden /></IconButton>}
          <IconButton label="キーボード操作" keys="?" onClick={() => setHelp(true)}><Keyboard aria-hidden /></IconButton>
          <Menu
            trigger={<button type="button" aria-label="配色" className="press flex h-control w-control items-center justify-center rounded-control hover:bg-hover">{theme === "auto" ? <Monitor className="size-4" aria-hidden /> : theme === "light" ? <Sun className="size-4" aria-hidden /> : <Moon className="size-4" aria-hidden />}</button>}
            items={([["auto", "端末に合わせる", Monitor], ["light", "明るい配色", Sun], ["dark", "暗い配色", Moon]] as const).map(([v, label, Icon]) => ({ label, icon: <Icon aria-hidden />, checked: theme === v, onSelect: () => setTheme(v) }))}
          />
        </div>
      </div>
      <Current key={page.id} />
      <CommandPalette open={search} onOpenChange={setSearch} commands={commands} />
      <Dialog open={help} onOpenChange={setHelp} title="キーボード操作">
        <div className="flex flex-col gap-6">
          {shortcuts.map(([group, keys]) => (
            <section key={group}>
              <h3 className="pb-1 font-bold">{group}</h3>
              <dl>{keys.map(([k, name]) => <div key={k} className="flex h-control items-center justify-between border-b border-border"><dt>{name}</dt><dd><Kbd keys={k} /></dd></div>)}</dl>
            </section>
          ))}
        </div>
      </Dialog>
    </div>
  )
}

function Pages({ app, current, small }: { app: AppDef; current: PageDef; small: boolean }) {
  const [root, thumb] = useThumb<HTMLElement>(current.id)
  const link = (p: PageDef) => {
    const a = (
      <a
        key={p.id} href={`#${p.id}`} data-thumb={p.id} aria-label={small ? p.name : undefined} aria-current={p === current ? "page" : undefined}
        className={cn("relative flex h-control items-center gap-2 whitespace-nowrap rounded-control transition-colors [&_svg]:size-4 [&_svg]:shrink-0", small ? "w-control justify-center" : "px-2", p === current ? "text-text" : "text-text-muted hover:bg-hover hover:text-text")}
      >
        {p.icon}{!small && <>{p.name}{p.field && <ArrowUpRight className="ml-auto" aria-hidden />}</>}
      </a>
    )
    return small ? <Tooltip key={p.id} label={p.name}>{a}</Tooltip> : a
  }
  const field = app.pages.filter((p) => p.field)
  return (
    <nav ref={root} aria-label="画面" className="relative flex flex-col gap-px">
      {thumb && <span aria-hidden style={thumb} className="thumb rounded-control border border-border bg-surface shadow-control" />}
      {app.pages.filter((p) => !p.field).map(link)}
      {field.length > 0 && (small ? <span className="my-1 border-t border-border-strong" /> : <h2 className="px-2 pb-1 pt-4 text-text-muted">現場</h2>)}
      {field.map(link)}
    </nav>
  )
}

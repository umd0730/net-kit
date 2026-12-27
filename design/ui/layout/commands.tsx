import { Search } from "lucide-react"
import { Dialog as D } from "radix-ui"
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import { usePersistentState, useReturnFocus } from "@ui/lib/hooks"
import { isComposing, toHalfWidth } from "@ui/lib/input"
import { cn } from "@ui/lib/utils"
import { Kbd } from "../kbd"

/** id は最近使ったものを覚えるための名前。kind は右端に出す種類（操作、画面、設備、案件など） */
export interface Command { id: string; name: string; kind: string; icon?: ReactNode; keywords?: string; keys?: string; run: () => void }

const Registry = createContext<{ actions: Command[]; set: (key: string, list: Command[] | null) => void }>(null!)
export function CommandProvider({ children }: { children: ReactNode }) {
  const [map, setMap] = useState<Record<string, Command[]>>({})
  // set は作り直さない。登録のたびに変わると、useActions の登録と描画が止まらなくなる
  const set = useCallback((key: string, list: Command[] | null) => setMap((m) => { const { [key]: _, ...rest } = m; return list ? { ...rest, [key]: list } : rest }), [])
  const value = useMemo(() => ({ actions: Object.values(map).flat(), set }), [map, set])
  return <Registry.Provider value={value}>{children}</Registry.Provider>
}

/** 表示中の画面でできる操作を Ctrl+K に出す。実行する中身は常に最新のものを使う */
export function useActions(list: Omit<Command, "kind">[]) {
  const id = useId(), { set } = useContext(Registry), latest = useRef(list)
  latest.current = list
  const names = list.map((c) => c.name).join("\n")
  useEffect(() => {
    set(id, latest.current.map((c) => ({ ...c, kind: "操作", run: () => latest.current.find((x) => x.id === c.id)?.run() })))
    return () => set(id, null)
  }, [id, set, names])
}

const normal = (s: string) => toHalfWidth(s).toLowerCase()

/** 画面、対象、操作を名前で探して実行する。何も入力しなければ、この画面の操作と最近使ったものを出す */
export function CommandPalette({ open, onOpenChange, commands }: { open: boolean; onOpenChange: (o: boolean) => void; commands: Command[] }) {
  const { actions } = useContext(Registry), onCloseAutoFocus = useReturnFocus(open)
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-dialog animate-open bg-scrim data-[state=closed]:animate-close" />
        <div className="pointer-events-none fixed inset-0 z-dialog flex items-start justify-center p-12">
          <D.Content onCloseAutoFocus={onCloseAutoFocus} data-modal aria-describedby={undefined} className="pointer-events-auto flex w-palette max-w-full animate-open flex-col overflow-hidden rounded-overlay border border-border-strong bg-raised shadow-overlay data-[state=closed]:animate-close">
            <D.Title className="sr-only">検索</D.Title>
            <Palette commands={[...actions, ...commands]} onDone={() => onOpenChange(false)} />
          </D.Content>
        </div>
      </D.Portal>
    </D.Root>
  )
}

function Palette({ commands, onDone }: { commands: Command[]; onDone: () => void }) {
  const id = useId(), list = useRef<HTMLUListElement>(null)
  const [recent, setRecent] = usePersistentState<string[]>("recent", [])
  const [query, setQuery] = useState("")
  const [index, setIndex] = useState(0)
  const words = normal(query).split(/\s+/).filter(Boolean)
  const found = words.length
    ? commands.filter((c) => words.every((w) => normal(`${c.name} ${c.kind} ${c.keywords ?? ""}`).includes(w)))
        // 名前の先頭で一致するものを上に
        .sort((a, b) => Number(normal(b.name).startsWith(words[0])) - Number(normal(a.name).startsWith(words[0]))).slice(0, 50)
    : [...commands.filter((c) => c.kind === "操作"), ...recent.flatMap((r) => commands.find((c) => c.id === r && c.kind !== "操作") ?? []), ...commands.filter((c) => c.kind === "画面" && !recent.includes(c.id))]

  const run = (c: Command) => { setRecent((r) => [c.id, ...r.filter((x) => x !== c.id)].slice(0, 5)); onDone(); requestAnimationFrame(c.run) }
  const onKeyDown = (e: KeyboardEvent) => {
    if (isComposing(e) || !found.length) return
    const d = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (d) { e.preventDefault(); const n = (index + d + found.length) % found.length; setIndex(n); list.current?.children[n]?.scrollIntoView({ block: "nearest" }) }
    if (e.key === "Enter") { e.preventDefault(); run(found[index]) }
  }
  return (
    <>
      <div className="flex h-bar shrink-0 items-center gap-3 border-b border-border px-4">
        <Search className="size-4 shrink-0 text-text-muted" aria-hidden />
        <input role="combobox" aria-label="画面、対象、操作を検索" aria-expanded aria-controls={`${id}-list`} aria-activedescendant={found.length ? `${id}-${index}` : undefined} autoComplete="off" spellCheck={false} value={query} onChange={(e) => { setQuery(e.target.value); setIndex(0) }} onKeyDown={onKeyDown} className="h-control min-w-0 flex-1 bg-transparent text-heading outline-none" />
      </div>
      {found.length ? (
        <ul ref={list} id={`${id}-list`} role="listbox" aria-label="検索結果" className="max-h-palette overflow-y-auto p-1">
          {found.map((c, i) => (
            <li key={c.id} id={`${id}-${i}`} role="option" aria-selected={i === index} onPointerMove={() => setIndex(i)} onClick={() => run(c)} className={cn("flex min-h-row items-center gap-3 rounded-control px-3 py-1 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-text-muted", i === index && "bg-hover")}>
              {c.icon}
              <span className="min-w-0 flex-1">{c.name}</span>
              {c.keys ? <Kbd keys={c.keys} /> : <span className="shrink-0 text-text-muted">{c.kind}</span>}
            </li>
          ))}
        </ul>
      ) : <p id={`${id}-list`} className="px-4 py-6 text-text-muted">一致するものがありません</p>}
    </>
  )
}

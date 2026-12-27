import { ChevronRight, Copy } from "lucide-react"
import { Collapsible as C } from "radix-ui"
import { useEffect, useState, type ReactNode } from "react"
import { usePersistentState } from "@ui/lib/hooks"
import { cn } from "@ui/lib/utils"
import { DrawnCheck } from "./button"

export interface Detail { name: string; value: ReactNode; /** 渡すと、押してコピーできる */ copy?: string }

/** 1件の属性。名前と値を2列にそろえる。伝票や型番のように書き写す値は、押すとコピーできる */
export function Details({ items }: { items: Detail[] }) {
  return (
    <dl className="w-full">
      {items.map((d) => (
        <div key={d.name} className="flex items-baseline gap-4 border-b border-border py-2">
          <dt className="w-field-sm shrink-0 text-text-muted">{d.name}</dt>
          <dd className="min-w-0 flex-1">{d.copy ? <CopyValue text={d.copy}>{d.value}</CopyValue> : d.value}</dd>
        </div>
      ))}
    </dl>
  )
}

function CopyValue({ text, children }: { text: string; children: ReactNode }) {
  const [done, setDone] = useState(false)
  useEffect(() => { if (!done) return; const id = setTimeout(() => setDone(false), 1500); return () => clearTimeout(id) }, [done])
  return (
    <button type="button" aria-label={`${text}をコピー`} onClick={() => navigator.clipboard?.writeText(text).then(() => setDone(true), () => {})} className="group/copy -ml-2 flex max-w-full items-center gap-2 rounded-control px-2 text-left transition-colors hover:bg-hover">
      <span className="min-w-0">{children}</span>
      <span aria-hidden className={cn("size-4 shrink-0", !done && "text-text-muted opacity-0 transition-opacity group-hover/copy:opacity-100 group-focus-visible/copy:opacity-100")}>{done ? <DrawnCheck /> : <Copy className="size-4" />}</span>
      <span role="status" className="sr-only">{done ? "コピーしました" : ""}</span>
    </button>
  )
}

/** 普段は見なくてよい内容をたたむ。summary に中身の要点を書き、開かなくても足りるようにする。開閉は記憶する */
export function Disclosure({ id, title, summary, children }: { id: string; title: string; summary?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = usePersistentState(`disclosure:${id}`, false)
  return (
    <C.Root open={open} onOpenChange={setOpen} className="w-full border-b border-border">
      <C.Trigger className="focus-inset flex min-h-row w-full items-center gap-2 text-left transition-colors hover:bg-hover">
        <ChevronRight className={cn("size-4 shrink-0 text-text-muted transition-transform", open && "rotate-90")} aria-hidden />
        <span className="font-bold">{title}</span><span className="ml-auto truncate pr-2 text-text-muted">{!open && summary}</span>
      </C.Trigger>
      <C.Content className="pb-3 pl-6 pt-1">{children}</C.Content>
    </C.Root>
  )
}

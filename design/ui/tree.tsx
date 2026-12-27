import { ChevronRight } from "lucide-react"
import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import { cn } from "@ui/lib/utils"

export interface TreeNode { id: string; label: string; note?: ReactNode; children?: TreeNode[] }

/** 親子のある一覧。設備と部品の構成、フォルダーなど。↑↓ で移動、→ で開く、← で閉じるか親へ戻る */
export function Tree({ label, nodes, value, onChange, initialOpen = [] }: { label: string; nodes: TreeNode[]; value: string | null; onChange: (id: string) => void; initialOpen?: string[] }) {
  const [open, setOpen] = useState(() => new Set(initialOpen))
  const root = useRef<HTMLDivElement>(null)
  const rows = useMemo(() => {
    const out: { node: TreeNode; depth: number; parent: string | null }[] = []
    const walk = (l: TreeNode[], depth: number, parent: string | null) => l.forEach((node) => { out.push({ node, depth, parent }); if (node.children && open.has(node.id)) walk(node.children, depth + 1, node.id) })
    walk(nodes, 0, null)
    return out
  }, [nodes, open])
  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n })
  const go = (id: string | null | undefined) => { if (id) { onChange(id); requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-node="${id}"]`)?.focus()) } }
  const active = rows.some((r) => r.node.id === value) ? value : rows[0]?.node.id
  const onKeyDown = (i: number) => (e: KeyboardEvent) => {
    const { node, parent } = rows[i], shown = open.has(node.id)
    const act = {
      ArrowDown: () => go(rows[i + 1]?.node.id), ArrowUp: () => go(rows[i - 1]?.node.id), Home: () => go(rows[0].node.id), End: () => go(rows.at(-1)!.node.id),
      ArrowRight: () => (node.children && !shown ? toggle(node.id) : go(node.children?.[0].id)),
      ArrowLeft: () => (node.children && shown ? toggle(node.id) : go(parent)),
      " ": () => node.children && toggle(node.id),
    }[e.key]
    if (act) { e.preventDefault(); act() }
  }
  return (
    <div ref={root} role="tree" aria-label={label} className="w-full">
      {rows.map(({ node, depth }, i) => {
        const on = node.id === value, shown = open.has(node.id)
        return (
          <div
            key={node.id} role="treeitem" data-node={node.id} aria-level={depth + 1} aria-selected={on} aria-expanded={node.children ? shown : undefined} tabIndex={node.id === active ? 0 : -1}
            onClick={() => onChange(node.id)} onDoubleClick={() => node.children && toggle(node.id)} onKeyDown={onKeyDown(i)}
            className={cn("focus-inset flex h-control cursor-pointer select-none items-center rounded-control pr-2", on ? "bg-selected" : "hover:bg-hover")}
          >
            {Array.from({ length: depth }, (_, d) => <span key={d} aria-hidden className="ml-3 h-full w-3 shrink-0 border-l border-border-strong" />)}
            <span aria-hidden onClick={(e) => { if (node.children) { e.stopPropagation(); toggle(node.id) } }} className="flex h-full w-6 shrink-0 items-center justify-center">{node.children && <ChevronRight className={cn("size-4 text-text-muted transition-transform", shown && "rotate-90")} />}</span>
            <span className="min-w-0 flex-1 truncate" title={node.label}>{node.label}</span>{node.note !== undefined && <span className="shrink-0 pl-4 text-text-muted">{node.note}</span>}
          </div>
        )
      })}
    </div>
  )
}

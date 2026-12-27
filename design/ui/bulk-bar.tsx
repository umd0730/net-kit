import { X } from "lucide-react"
import type { ReactNode } from "react"
import { IconButton } from "./button"

/** 行を選ぶと下に現れる、まとめて操作するための帯。選んだ行の近くで操作を終えられる */
export function BulkBar({ count, onClear, children }: { count: number; onClear: () => void; children: ReactNode }) {
  if (!count) return null
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-12 z-drawer flex justify-center">
      <div role="toolbar" aria-label="選択した行の操作" className="pointer-events-auto flex animate-rise items-center gap-1 rounded-overlay border border-border-strong bg-raised p-1 shadow-overlay">
        <span className="whitespace-nowrap px-3 font-bold">{count}件</span>
        {children}
        <IconButton label="選択を解除" keys="esc" onClick={onClear}><X aria-hidden /></IconButton>
      </div>
    </div>
  )
}

import type { ComponentType } from "react"
import { CopyButton } from "@ui/button"
import { cn } from "@ui/lib/utils"

// 動く見本と、見せるコードを同じファイルから読む。両者が食い違うことがない
const sources = import.meta.glob<string>("./samples/*.tsx", { query: "?raw", import: "default", eager: true })
const modules = import.meta.glob<{ default: ComponentType }>("./samples/*.tsx", { eager: true })
const path = (file: string) => `./samples/${file}.tsx`

export const demoOf = (file: string) => modules[path(file)].default

/** 見本のコード。ファイルの場所と、使っている部品の場所を添える */
export function Code({ file, className }: { file: string; className?: string }) {
  const source = sources[path(file)].trim()
  const parts = [...source.matchAll(/from "@ui\/((?!lib\/)[\w/-]+)"/g)].map((m) => `design/ui/${m[1]}.tsx`)
  return (
    <div className={cn("flex min-h-0 min-w-0 flex-col", className)}>
      <div className="flex min-h-bar shrink-0 items-center justify-between gap-4 border-b border-border py-2 pl-4 pr-3">
        <span className="min-w-0 select-all break-all font-bold">design/catalog/samples/{file}.tsx</span>
        <CopyButton text={() => source}>コードをコピー</CopyButton>
      </div>
      <pre tabIndex={0} aria-label={`${file}.tsx のコード`} className="focus-inset min-h-0 flex-1 overflow-auto p-4"><code>{source}</code></pre>
      <ul aria-label="使っている部品" className="flex shrink-0 flex-wrap gap-x-4 border-t border-border px-4 py-2 text-text-muted">
        {parts.map((p) => <li key={p} className="select-all">{p}</li>)}
      </ul>
    </div>
  )
}

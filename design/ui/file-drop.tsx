import { File, RotateCw, Upload, X } from "lucide-react"
import { useRef, useState } from "react"
import { formatFixed, formatInt } from "@ui/lib/format"
import { cn } from "@ui/lib/utils"
import { IconButton } from "./button"

export interface Attachment { id: string; name: string; size: number; /** 0〜1。1で完了 */ progress: number; error?: string; /** 送り直せば直る失敗 */ retry?: boolean }
const sizeOf = (n: number) => (n < 1_000_000 ? `${formatInt(Math.max(1, n / 1000))} KB` : `${formatFixed(n / 1_000_000, 1)} MB`)

/** 添付。落とす、押して選ぶ、貼り付けるのどれでも入る。送る進み具合と失敗は、そのファイルの行に出す */
export function FileDrop({ label, accept, files, onAdd, onRemove, onRetry }: { label: string; accept?: string; files: Attachment[]; onAdd: (f: File[]) => void; onRemove: (id: string) => void; onRetry: (id: string) => void }) {
  const [over, setOver] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const take = (l: FileList | null) => { if (l?.length) onAdd([...l]) }
  return (
    <div className="w-full" onPaste={(e) => take(e.clipboardData.files)}>
      <button
        type="button" onClick={() => input.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); take(e.dataTransfer.files) }}
        className={cn("flex w-full items-center justify-center gap-2 rounded-control border border-dashed py-6 transition-colors", over ? "border-brand bg-selected" : "border-border-control hover:bg-hover")}
      ><Upload className="size-4 text-text-muted" aria-hidden />{label}</button>
      <input ref={input} type="file" multiple accept={accept} tabIndex={-1} aria-hidden className="hidden" onChange={(e) => { take(e.target.files); e.target.value = "" }} />
      <ul>
        {files.map((f) => (
          <li key={f.id} className="relative flex min-h-row items-center gap-2 border-b border-border pl-2">
            <File className="size-4 shrink-0 text-text-muted" aria-hidden />
            <span className="min-w-0 flex-1 truncate" title={f.name}>{f.name}</span>
            <span className={cn("shrink-0", f.error ? "text-danger" : "text-text-muted")}>{f.error ?? (f.progress < 1 ? `${Math.floor(f.progress * 100)}%` : sizeOf(f.size))}</span>
            {f.error && f.retry && <IconButton label={`${f.name}を再送`} onClick={() => onRetry(f.id)}><RotateCw aria-hidden /></IconButton>}
            <IconButton label={f.progress < 1 && !f.error ? `${f.name}の送信を中止` : `${f.name}を削除`} onClick={() => onRemove(f.id)}><X aria-hidden /></IconButton>
            {f.progress < 1 && !f.error && <span role="progressbar" aria-label={f.name} aria-valuenow={Math.floor(f.progress * 100)} style={{ width: `${f.progress * 100}%` }} className="absolute -bottom-px left-0 border-b-2 border-brand" />}
          </li>
        ))}
      </ul>
    </div>
  )
}

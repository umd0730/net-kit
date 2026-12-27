import { useRef, useState } from "react"
import { isComposing } from "@ui/lib/input"
import { cn } from "@ui/lib/utils"

/**
 * 文章をその場で直す。押すと入力欄になり、Enterか欄の外を押すと確定、Escで取り消す。Shift+Enterで改行する。
 * 読むときと直すときで、文字の位置と行の幅を変えない。キーで終えると、元の文へフォーカスが戻る。
 */
export function InlineEdit({ label, value, placeholder = "未記入", onCommit, className }: { label: string; value: string; placeholder?: string; onCommit: (v: string) => void; className?: string }) {
  const [editing, setEditing] = useState(false)
  const cancelled = useRef(false), back = useRef(false)
  // 直している間に、まわりの操作で対象が変わることがある。始めた時の対象へ書き戻す
  const target = useRef({ value, onCommit })
  const face = "block w-full rounded-control border px-2 py-1 text-left"
  if (!editing) return (
    <button type="button" autoFocus={back.current} aria-label={`${label}を編集 ${value || placeholder}`} onClick={() => { cancelled.current = back.current = false; target.current = { value, onCommit }; setEditing(true) }} className={cn(face, "cursor-text whitespace-pre-wrap border-transparent transition-colors hover:border-border-control", !value && "text-text-muted", className)}>
      {value || placeholder}
    </button>
  )
  return (
    <textarea
      autoFocus aria-label={label} defaultValue={target.current.value} rows={1}
      onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
      onKeyDown={(e) => {
        if (isComposing(e)) return
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancelled.current = back.current = true; setEditing(false) }
        if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); back.current = true; e.currentTarget.blur() }
      }}
      onBlur={(e) => { if (cancelled.current) return; const v = e.currentTarget.value.trim(); setEditing(false); if (v !== target.current.value) target.current.onCommit(v) }}
      className={cn(face, "field-sizing-content resize-none border-brand bg-surface outline-none", className)}
    />
  )
}

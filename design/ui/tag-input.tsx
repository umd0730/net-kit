import { X } from "lucide-react"
import { useRef, useState } from "react"
import { isComposing } from "@ui/lib/input"
import { cn } from "@ui/lib/utils"

/**
 * 複数の値を1つの欄に入れる。図番や宛先のように、数が決まっていないものに使う。
 * Enter、読点、カンマで確定する。Excelの列を貼り付けると、1行ずつ分かれて入る。空の欄で Backspace を押すと最後の1つを外す。
 */
export function TagInput({ value, onChange, clean = (s) => s.trim(), check, disabled, className, ...props }: {
  id?: string; "aria-label"?: string; "aria-invalid"?: true; "aria-describedby"?: string
  value: string[]; onChange: (v: string[]) => void
  /** 確定するときの整形 */
  clean?: (s: string) => string
  /** 正しい値か。正しくない札は赤くする */
  check?: (s: string) => boolean
  disabled?: boolean; className?: string
}) {
  const [text, setText] = useState("")
  const input = useRef<HTMLInputElement>(null)
  const composing = useRef(false)
  const add = (raw: string) => {
    const next = raw.split(/[\n\t,、，]/).map(clean).filter(Boolean)
    if (next.length) onChange([...new Set([...value, ...next])])
    setText("")
  }
  return (
    <div
      role="group" aria-disabled={disabled || undefined}
      onPointerDown={(e) => { if (e.target === e.currentTarget && !disabled) { e.preventDefault(); input.current?.focus() } }}
      className={cn("flex min-h-control w-full cursor-text flex-wrap items-center gap-1 rounded-control border p-1 transition-colors", disabled ? "cursor-not-allowed border-border bg-bg text-text-disabled" : props["aria-invalid"] ? "border-danger bg-danger-subtle" : "border-border-control bg-surface hover:border-text-muted", "has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-focus", className)}
    >
      {value.map((v) => {
        const bad = check && !check(v)
        return (
          <span key={v} className={cn("flex h-6 items-center gap-1 whitespace-nowrap rounded-mark pl-2", bad ? "bg-danger-subtle text-danger" : "bg-hover", disabled && "pr-2")}>
            {v}
            {!disabled && <button type="button" tabIndex={-1} aria-label={`${v}を削除`} onClick={() => { onChange(value.filter((x) => x !== v)); input.current?.focus() }} className="flex size-6 items-center justify-center rounded-mark text-text-muted transition-colors hover:text-text"><X className="size-3" aria-hidden /></button>}
          </span>
        )
      })}
      <input
        ref={input} {...props} data-idle={text ? undefined : ""} disabled={disabled} value={text} autoComplete="off" spellCheck={false}
        onChange={(e) => { if (!composing.current && /[,、，]/.test(e.target.value)) add(e.target.value); else setText(e.target.value) }}
        onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}
        onPaste={(e) => { const s = e.clipboardData.getData("text"); if (/[\n\t,、]/.test(s)) { e.preventDefault(); add(s) } }}
        onBlur={() => text && add(text)}
        onKeyDown={(e) => {
          if (isComposing(e)) return
          if (e.key === "Enter" && text) { e.preventDefault(); add(text) }
          if (e.key === "Backspace" && !text && value.length) { e.preventDefault(); onChange(value.slice(0, -1)) }
        }}
        className="h-6 min-w-12 flex-1 bg-transparent px-1 outline-none"
      />
    </div>
  )
}

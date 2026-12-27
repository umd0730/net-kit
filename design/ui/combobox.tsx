import { Check, ChevronDown, Plus } from "lucide-react"
import { Popover as P } from "radix-ui"
import { useId, useRef, useState } from "react"
import { isComposing, toHalfWidth } from "@ui/lib/input"
import { cn } from "@ui/lib/utils"
import type { Choice } from "./choice"
import { Input } from "./input"

/**
 * 打って探して選ぶ。候補が10件を超えるときに Select の代わりに使う。名称だけでなく keywords と note からも見つかる。
 * onAdd を渡すと、候補にない名前をその場で足せる。選ばずに離れたら、前の値に戻す。
 */
export function Combobox({ value, onChange, options, onAdd, disabled, className, ...props }: {
  id?: string; "aria-label"?: string; "aria-invalid"?: true; "aria-describedby"?: string
  value: string; onChange: (v: string) => void; options: (Choice & { keywords?: string })[]; onAdd?: (name: string) => void; disabled?: boolean; className?: string
}) {
  const list = useId(), input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState<string | null>(null) // null は、まだ打っていない状態。全件を出す
  const [open, setOpen] = useState(false)
  const [index, setIndex] = useState(0)
  const label = options.find((o) => o.value === value)?.label ?? ""
  const q = toHalfWidth(query ?? "").toLowerCase()
  const hits = options.filter((o) => toHalfWidth(`${o.label} ${o.note ?? ""} ${o.keywords ?? ""}`).toLowerCase().includes(q))
  const addable = !!onAdd && !!query?.trim() && !options.some((o) => o.label === query.trim())
  const count = hits.length + (addable ? 1 : 0)
  const show = () => { setIndex(Math.max(0, options.findIndex((o) => o.value === value))); setOpen(true) }
  const close = () => { setOpen(false); setQuery(null) }
  const pick = (i: number) => { if (hits[i]) { if (hits[i].disabled) return; onChange(hits[i].value) } else if (addable) onAdd!(query!.trim()); else return; close() }
  const move = (d: number) => { if (!count) return; const n = (index + d + count) % count; setIndex(n); document.getElementById(`${list}-${n}`)?.scrollIntoView({ block: "nearest" }) }
  return (
    <P.Root open={open} onOpenChange={(o) => !o && close()}>
      <P.Anchor asChild>
        <span className={cn("relative flex w-full", className)}>
          <Input
            ref={input} role="combobox" aria-expanded={open} aria-controls={list} aria-autocomplete="list" aria-activedescendant={open && count ? `${list}-${index}` : undefined} {...props}
            disabled={disabled} value={query ?? label} title={label} className="truncate pr-8"
            onClick={(e) => { if (!open) { show(); e.currentTarget.select() } }}
            onChange={(e) => { setQuery(e.target.value); setIndex(0); setOpen(true) }}
            onBlur={close}
            onKeyDown={(e) => {
              if (isComposing(e)) return
              if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (open) move(e.key === "ArrowDown" ? 1 : -1); else show() }
              else if (e.key === "Enter" && open) { e.preventDefault(); pick(index) }
              else if (e.key === "Escape" && open) { e.preventDefault(); e.stopPropagation(); close() }
            }}
          />
          <ChevronDown className="pointer-events-none absolute inset-y-0 right-2 my-auto size-4 text-text-muted" aria-hidden />
        </span>
      </P.Anchor>
      <P.Portal>
        <P.Content align="start" sideOffset={4} collisionPadding={8} onOpenAutoFocus={(e) => e.preventDefault()} onCloseAutoFocus={(e) => e.preventDefault()} onInteractOutside={(e) => { if (input.current?.contains(e.target as Node)) e.preventDefault() }} onPointerDown={(e) => e.preventDefault()} role="presentation" className="z-menu min-w-(--radix-popover-trigger-width) max-w-dialog animate-open overflow-hidden rounded-overlay border border-border-strong bg-raised shadow-overlay">
          <ul id={list} role="listbox" aria-label={props["aria-label"] ?? "候補"} className="max-h-palette overflow-y-auto p-1">
            {hits.map((o, i) => (
              <li key={o.value} id={`${list}-${i}`} role="option" aria-selected={o.value === value} aria-disabled={o.disabled} onPointerMove={() => setIndex(i)} onClick={() => pick(i)} className={cn("flex min-h-control items-center gap-2 rounded-control px-2 py-1", i === index && "bg-hover", o.disabled && "text-text-disabled")}>
                <span className="w-4 shrink-0">{o.value === value && <Check className="size-4" aria-hidden />}</span>
                <span className="min-w-0 flex-1">{o.label}</span>{o.note !== undefined && <span className="shrink-0 pl-4 text-text-muted">{o.note}</span>}
              </li>
            ))}
            {addable && <li id={`${list}-${hits.length}`} role="option" aria-selected={false} onPointerMove={() => setIndex(hits.length)} onClick={() => pick(hits.length)} className={cn("flex min-h-control items-center gap-2 rounded-control px-2", index === hits.length && "bg-hover")}><Plus className="size-4 shrink-0" aria-hidden />「{query!.trim()}」を追加</li>}
            {!count && <li className="px-2 py-1 text-text-muted">一致する候補がありません</li>}
          </ul>
        </P.Content>
      </P.Portal>
    </P.Root>
  )
}

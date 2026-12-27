import { ToggleGroup } from "radix-ui"
import type { ReactNode } from "react"
import { formatInt } from "@ui/lib/format"
import { useThumb } from "@ui/lib/hooks"
import { cn } from "@ui/lib/utils"

/** 2〜5件から1つを選ぶ。件数を渡すと、絞り込む前に結果の量がわかる。選び直すと、つまみが選んだ位置へ滑る */
export function Segmented<T extends string>({ label, value, onChange, options, disabled, className }: {
  label: string
  value: T
  onChange: (v: T) => void
  options: { value: T; label: ReactNode; name?: string; count?: number }[]
  disabled?: boolean
  className?: string
}) {
  const [root, thumb] = useThumb<HTMLDivElement>(value)
  return (
    <ToggleGroup.Root
      ref={root}
      type="single"
      aria-label={label}
      value={value}
      disabled={disabled}
      onValueChange={(v) => v && onChange(v as T)}
      className={cn("relative flex h-control shrink-0 rounded-control bg-hover", className)}
    >
      {thumb && <span aria-hidden style={thumb} className={cn("thumb rounded-control border border-border-strong bg-raised", disabled ? "bg-bg" : "shadow-control")} />}
      {options.map((o) => (
        <ToggleGroup.Item
          key={o.value}
          value={o.value}
          data-thumb={o.value}
          aria-label={o.name}
          className="group relative flex flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-control px-3 text-text-muted transition-colors hover:text-text disabled:cursor-not-allowed disabled:text-text-disabled data-[state=on]:text-text disabled:data-[state=on]:text-text-disabled"
        >
          {/* 太字にしても幅が変わらないように、太字の幅を先に確保する */}
          <span className="grid">
            <span aria-hidden className="invisible col-start-1 row-start-1 font-bold">{o.label}</span>
            <span className="col-start-1 row-start-1 text-center group-data-[state=on]:font-bold">{o.label}</span>
          </span>
          {o.count !== undefined && <span>{formatInt(o.count)}</span>}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  )
}

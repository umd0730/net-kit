import { Check, ChevronDown, LoaderCircle } from "lucide-react"
import { Select as S } from "radix-ui"
import { cn } from "@ui/lib/utils"

export interface Option { value: string; label: string }

interface Props {
  value: string
  onChange: (v: string) => void
  options: Option[]
  id?: string
  "aria-label"?: string
  "aria-invalid"?: true
  "aria-describedby"?: string
  disabled?: boolean
  loading?: boolean
  className?: string
}

/** 5件以上、または選択肢が変わる場合に使う。4件以下で幅に収まるなら Segmented */
export function Select({ value, onChange, options, disabled, loading, className, ...aria }: Props) {
  const empty = !loading && options.length === 0
  return (
    <S.Root value={value} onValueChange={onChange} disabled={disabled || loading || empty}>
      <S.Trigger
        {...aria}
        aria-busy={loading || undefined}
        title={options.find((o) => o.value === value)?.label}
        className={cn(
          "flex h-control w-full min-w-0 items-center justify-between gap-2 whitespace-nowrap text-left transition-colors hover:border-text-muted aria-invalid:border-danger aria-invalid:bg-danger-subtle disabled:cursor-not-allowed disabled:border-border disabled:text-text-disabled rounded-control border border-border-control bg-surface px-2 disabled:bg-bg",
          className,
        )}
      >
        <span className="truncate">{loading ? "読み込み中" : empty ? "選択肢がありません" : <S.Value placeholder="未選択" />}</span>
        {loading ? <LoaderCircle className="size-4 shrink-0 animate-spin" aria-hidden /> : <ChevronDown className="size-4 shrink-0 text-text-muted" aria-hidden />}
      </S.Trigger>
      <S.Portal>
        <S.Content position="popper" sideOffset={4} collisionPadding={8} className="z-menu max-h-(--radix-select-content-available-height) min-w-(--radix-select-trigger-width) origin-(--radix-select-content-transform-origin) animate-open overflow-y-auto rounded-overlay border border-border-strong bg-raised shadow-overlay">
          <S.Viewport className="p-1">
            {options.map((o) => (
              <S.Item key={o.value} value={o.value} className="flex h-control items-center gap-2 whitespace-nowrap rounded-control pl-2 pr-3 outline-none data-highlighted:bg-hover data-[state=checked]:font-bold">
                <span className="flex w-4 shrink-0"><S.ItemIndicator><Check className="size-4" aria-hidden /></S.ItemIndicator></span>
                <S.ItemText>{o.label}</S.ItemText>
              </S.Item>
            ))}
          </S.Viewport>
        </S.Content>
      </S.Portal>
    </S.Root>
  )
}

import { LoaderCircle } from "lucide-react"
import { RadioGroup as R, Switch as S } from "radix-ui"
import { useId, type ReactNode } from "react"
import { useBusy } from "@ui/lib/hooks"
import { cn } from "@ui/lib/utils"
import { DrawnCheck } from "./button"
import { Checkbox } from "./checkbox"

export interface Choice { value: string; label: string; /** 右端に添える短い値。件数、価格など */ note?: ReactNode; disabled?: boolean }
const row = "flex min-h-control w-full items-center gap-2 rounded-control px-2 py-1 text-left transition-colors"
const tone = (on: boolean, disabled?: boolean) => (disabled ? "cursor-not-allowed text-text-disabled" : on ? "cursor-pointer bg-selected" : "cursor-pointer hover:bg-hover")

/** いくつでも選べる一覧。行のどこを押しても切り替わる。all を付けると、先頭に全件の切り替えが出る */
export function CheckList({ label, value, onChange, options, all, disabled }: { label: string; value: string[]; onChange: (v: string[]) => void; options: Choice[]; all?: boolean; disabled?: boolean }) {
  const id = useId()
  const usable = options.filter((o) => !o.disabled).map((o) => o.value)
  const full = usable.every((v) => value.includes(v))
  const toggle = (v: string) => onChange(options.map((o) => o.value).filter((x) => (x === v ? !value.includes(x) : value.includes(x))))
  return (
    <div role="group" aria-labelledby={id} className="flex w-full flex-col gap-px">
      <span id={id} className="pb-1 font-bold">{label}</span>
      {all && (
        <label className={cn(row, tone(false, disabled))}>
          <Checkbox disabled={disabled} checked={full ? true : value.length ? "indeterminate" : false} onCheckedChange={() => onChange(full ? [] : usable)} />
          <span className="flex-1">すべて</span><span className="text-text-muted">{value.length} / {options.length}</span>
        </label>
      )}
      {options.map((o) => {
        const on = value.includes(o.value), off = disabled || o.disabled
        return (
          <label key={o.value} className={cn(row, tone(on, off))}>
            <Checkbox disabled={off} checked={on} onCheckedChange={() => toggle(o.value)} />
            <span className="min-w-0 flex-1">{o.label}</span>{o.note !== undefined && <span className={cn(!off && "text-text-muted")}>{o.note}</span>}
          </label>
        )
      })}
    </div>
  )
}

/** 1つだけ選ぶ一覧。選んだ行の右端にチェックを出す。↑↓ で選び直せる */
export function ChoiceList({ label, value, onChange, options, disabled }: { label: string; value: string; onChange: (v: string) => void; options: Choice[]; disabled?: boolean }) {
  const id = useId()
  return (
    <R.Root aria-labelledby={id} value={value} onValueChange={onChange} disabled={disabled} className="flex w-full flex-col gap-px">
      <span id={id} className="pb-1 font-bold">{label}</span>
      {options.map((o) => {
        const on = value === o.value, off = disabled || o.disabled
        return (
          <R.Item key={o.value} value={o.value} disabled={o.disabled} className={cn("focus-inset", row, tone(on, off))}>
            <span className="min-w-0 flex-1">{o.label}</span>{o.note !== undefined && <span className={cn(!off && "text-text-muted")}>{o.note}</span>}
            <span className="size-4 shrink-0">{on && <DrawnCheck />}</span>
          </R.Item>
        )
      })}
    </R.Root>
  )
}

/** 入と切。切り替えた瞬間に効く設定に使う。保存ボタンで確定する画面では Checkbox にする */
export function Switch({ label, checked, onChange, disabled, loading, className }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; /** 機器の応答を待っている間 */ loading?: boolean; className?: string }) {
  const id = useId(), busy = useBusy(!!loading)
  return (
    <span className={cn("flex min-h-control items-center justify-between gap-4", className)}>
      <label htmlFor={id} className={cn("min-w-0", disabled ? "text-text-disabled" : "cursor-pointer")}>{label}</label>
      <S.Root
        id={id} checked={checked} disabled={disabled} aria-busy={loading || undefined} onCheckedChange={(v) => !loading && onChange(v)}
        className="flex w-switch shrink-0 items-center rounded-full border border-border-control bg-surface p-px transition-colors hover:border-text-muted disabled:cursor-not-allowed disabled:border-border disabled:bg-hover aria-busy:cursor-progress enabled:data-[state=checked]:border-primary enabled:data-[state=checked]:bg-primary"
      >
        <S.Thumb className="flex size-4 items-center justify-center rounded-full bg-border-control text-surface transition-transform duration-move data-disabled:bg-border-strong data-[state=checked]:translate-x-4 data-[state=checked]:not-data-disabled:bg-on-primary data-[state=checked]:not-data-disabled:text-primary">
          {busy && <LoaderCircle className="size-3 animate-spin" aria-hidden />}
        </S.Thumb>
      </S.Root>
    </span>
  )
}

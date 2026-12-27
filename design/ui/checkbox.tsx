import { Checkbox as C } from "radix-ui"
import type { ComponentProps } from "react"
import { cn } from "@ui/lib/utils"

type State = boolean | "indeterminate"

/** 白いチェック。付けたときに線を引いて描く。一部だけ選んでいるときは横線にする */
const Glyph = ({ state }: { state: State }) => (
  <svg viewBox="0 0 10 10" aria-hidden className="size-1/2 overflow-visible">
    {state && <path key={String(state)} d={state === "indeterminate" ? "M1.25 5H8.75" : "M1 5.4 3.9 8.6 9 1.6"} pathLength={1} strokeDasharray={1} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" className="animate-draw" />}
  </svg>
)
const circle = "flex size-check shrink-0 items-center justify-center rounded-full border text-on-primary"

/**
 * 丸いチェック。いくつでも選べるものに使う。1つだけ選ぶものは丸を付けず、選んだ行の右端にチェックを出す（ChoiceList）。
 * 見た目より4pxずつ広い範囲で押せる。
 */
export function Checkbox({ className, checked, ...props }: ComponentProps<typeof C.Root>) {
  return (
    <C.Root
      {...props}
      checked={checked}
      className={cn(circle, "press relative border-border-control bg-surface after:absolute after:-inset-1 hover:border-text-muted hover:bg-hover aria-invalid:border-danger disabled:cursor-not-allowed disabled:border-border disabled:bg-hover disabled:text-text-disabled enabled:data-[state=checked]:border-primary enabled:data-[state=checked]:bg-primary enabled:data-[state=indeterminate]:border-primary enabled:data-[state=indeterminate]:bg-primary", className)}
    >
      <Glyph state={checked ?? false} />
    </C.Root>
  )
}

/** 行やセルそのものが押す対象のときに添える印。見た目は Checkbox と同じで、ボタンにはしない */
export function CheckMark({ checked }: { checked: State }) {
  return <span aria-hidden className={cn(circle, "transition-colors", checked ? "border-primary bg-primary" : "border-border-control bg-surface")}><Glyph state={checked} /></span>
}

import { Tooltip as T } from "radix-ui"
import type { ReactNode } from "react"
import { Kbd } from "./kbd"

export const TooltipProvider = ({ children }: { children: ReactNode }) => (
  <T.Provider delayDuration={400} skipDelayDuration={300}>{children}</T.Provider>
)

/** アイコンだけのボタンの名前とショートカット、または押せない理由を示す。操作に必須の情報は入れない */
export function Tooltip({ label, keys, children }: { label: string; keys?: string; children: ReactNode }) {
  return (
    <T.Root>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content sideOffset={6} collisionPadding={8} className="z-menu flex max-w-field-lg animate-open items-center gap-2 rounded-control border border-border-strong bg-raised px-2 py-1 text-text shadow-overlay">
          {label}{keys && <Kbd keys={keys} />}
        </T.Content>
      </T.Portal>
    </T.Root>
  )
}

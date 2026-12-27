import { ChevronDown } from "lucide-react"
import type { ComponentProps, ReactNode } from "react"
import { cn } from "@ui/lib/utils"
import { Button, buttonVariants } from "./button"
import { Menu, type MenuEntry } from "./popover"

/** いつもの操作を1回で、似た操作を右の矢印から選ぶ。どれが選ばれるかわからなくなるので、左の文言は選んだ後も変えない */
export function SplitButton({ variant = "default", items, label, children, ...props }: Omit<ComponentProps<typeof Button>, "size"> & { items: (MenuEntry | null)[]; /** 右の矢印の読み上げ名 */ label: string; children: ReactNode }) {
  return (
    <span className="inline-flex">
      <Button {...props} variant={variant} className="rounded-r-none">{children}</Button>
      <Menu align="end" items={items} trigger={<button type="button" aria-label={label} disabled={props.disabled || props.loading} className={cn(buttonVariants({ variant, size: "icon" }), "-ml-px rounded-l-none", variant === "primary" && "border-l-on-primary")}><ChevronDown aria-hidden /></button>} />
    </span>
  )
}

import { CircleAlert, Info, LoaderCircle, TriangleAlert } from "lucide-react"
import type { ReactNode } from "react"
import { cn } from "@ui/lib/utils"
import { Button } from "./button"

/** データがない領域の表示。理由と、次にできる操作だけを書く */
export function EmptyMessage({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <div className="flex flex-col items-center gap-3 px-4 py-12"><p>{children}</p>{action}</div>
}

/** 読み込みの失敗。必ず再試行できるようにする */
export function ErrorMessage({ children, onRetry }: { children: ReactNode; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center gap-3 px-4 py-12">
      <p className="flex items-start gap-1 text-danger"><CircleAlert className="mt-1 size-4 shrink-0" aria-hidden />{children}</p>
      <Button onClick={onRetry}>再試行</Button>
    </div>
  )
}

/** 画面の状態が続いている間、上端に出し続ける知らせ。通信断、閲覧だけの期間など。直れば消えるので、閉じるボタンは付けない */
export function Banner({ tone = "info", action, children }: { tone?: "info" | "warning" | "danger"; action?: ReactNode; children: ReactNode }) {
  const Icon = { info: Info, warning: TriangleAlert, danger: CircleAlert }[tone]
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={cn("flex min-h-bar w-full items-center gap-2 border-b py-2 pl-4 pr-3", tone === "danger" ? "border-danger bg-danger-subtle" : "border-border bg-bg")}>
      <Icon className={cn("size-4 shrink-0", { info: "text-text-muted", warning: "text-warning", danger: "text-danger" }[tone])} aria-hidden />
      <p className="min-w-0 flex-1">{children}</p>{action}
    </div>
  )
}

export function LoadingMessage({ className }: { className?: string }) {
  return (
    <div role="status" className={cn("flex items-center justify-center gap-2 px-4 py-12", className)}>
      <LoaderCircle className="size-4 animate-spin" aria-hidden />読み込み中
    </div>
  )
}

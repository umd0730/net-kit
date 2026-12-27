import { CircleAlert } from "lucide-react"
import { useId, type ComponentProps, type ReactNode } from "react"
import { cn } from "@ui/lib/utils"

export interface FieldControlProps {
  id: string
  "aria-invalid"?: true
  "aria-describedby"?: string
}

const columnsOf = { 1: "grid-cols-1", 2: "grid-cols-2", 3: "grid-cols-3", 4: "grid-cols-4" }

/**
 * 入力欄の並び。項目名の行数、項目名の有無、エラーの有無が違っても、横に並んだ入力欄の高さがそろう。
 * Field を直接の子にする。最後の行のエラー文は、下の余白に収める。
 */
export function FieldGrid({ columns = 1, className, children }: { columns?: 1 | 2 | 3 | 4; className?: string; children: ReactNode }) {
  return <div className={cn("-mb-6 grid gap-x-4 gap-y-1", columnsOf[columns], className)}>{children}</div>
}

/**
 * 項目名、入力部品、エラー文を1組にする。エラー文の1行分は最初から空けてあり、出ても下の項目は動かない。
 * ボタンや切り替えを入力欄の横に並べるときは、label を省いて包むと高さがそろう。
 */
export function Field({ label, error, className, labelProps, children }: { label?: string; error?: string; className?: string; labelProps?: ComponentProps<"label">; children: (p: FieldControlProps) => ReactNode }) {
  const id = useId()
  return (
    <div className={cn("field min-w-0 gap-y-1", className)}>
      {label ? <label htmlFor={id} {...labelProps} className={cn("self-end justify-self-start font-bold", labelProps?.className)}>{label}</label> : <span />}
      <div className="flex min-w-0 flex-col items-start">{children({ id, "aria-invalid": error ? true : undefined, "aria-describedby": error ? `${id}-error` : undefined })}</div>
      <div>{error && <FieldError id={`${id}-error`}>{error}</FieldError>}</div>
    </div>
  )
}

function FieldError({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} className="flex animate-nudge items-start gap-1 text-danger">
      <CircleAlert className="mt-1 size-4 shrink-0" aria-hidden />
      {children}
    </p>
  )
}

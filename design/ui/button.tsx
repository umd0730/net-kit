import { cva, type VariantProps } from "class-variance-authority"
import { Copy, LoaderCircle } from "lucide-react"
import { useEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type MouseEvent, type ReactNode } from "react"
import { useBusy } from "@ui/lib/hooks"
import { isComposing } from "@ui/lib/input"
import { cn } from "@ui/lib/utils"
import { Tooltip } from "./tooltip"

export const buttonVariants = cva(
  "inline-flex h-control shrink-0 select-none items-center justify-center gap-1 whitespace-nowrap press rounded-control border aria-disabled:cursor-not-allowed [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        /** 最重要操作。1画面に1つ */
        primary:
          "border-primary bg-primary font-bold text-on-primary hover:border-primary-hover hover:bg-primary-hover active:border-primary-active active:bg-primary-active shadow-control aria-disabled:shadow-none aria-disabled:border-border aria-disabled:bg-bg aria-disabled:font-normal aria-disabled:text-text-disabled",
        default:
          "border-border-strong bg-surface text-text shadow-control hover:bg-hover active:bg-border aria-disabled:shadow-none aria-disabled:border-border aria-disabled:bg-bg aria-disabled:text-text-disabled",
        /** ツールバーや行の中の補助操作 */
        quiet: "border-transparent text-text hover:bg-hover active:bg-border aria-disabled:bg-transparent aria-disabled:text-text-disabled",
        /** 削除など。確認ダイアログの中で使う */
        danger:
          "border-danger bg-surface text-danger hover:bg-danger-subtle active:border-danger active:text-danger aria-disabled:border-border aria-disabled:bg-bg aria-disabled:text-text-disabled",
      },
      size: { text: "min-w-button px-3", icon: "w-control px-0" },
    },
    defaultVariants: { variant: "default", size: "text" },
  },
)

type Props = Omit<ComponentProps<"button">, "disabled"> &
  VariantProps<typeof buttonVariants> & {
    disabled?: boolean
    /** 押せない理由。渡すと無効になり、理由をツールチップで示す。フォーカスは受ける */
    disabledReason?: string
    /** 処理中。幅を保ったまま二重押しを防ぐ。150ms以内に終わる処理では回転の印を出さない */
    loading?: boolean
  }

export function Button({ variant, size, className, disabled, disabledReason, loading, onClick, children, ...props }: Props) {
  const busy = useBusy(!!loading)
  const inactive = disabled || loading || !!disabledReason
  const button = (
    <button
      type="button"
      {...props}
      disabled={disabled && !disabledReason}
      aria-disabled={disabled || disabledReason ? true : undefined}
      aria-busy={loading || undefined}
      onClick={(e: MouseEvent<HTMLButtonElement>) => (inactive ? e.preventDefault() : onClick?.(e))}
      className={cn(buttonVariants({ variant, size }), loading && "cursor-progress", busy && "relative", className)}
    >
      {busy ? (
        <>
          <span className="invisible inline-flex items-center gap-1">{children}</span>
          <LoaderCircle className="absolute animate-spin" aria-hidden />
          <span className="sr-only">処理中</span>
        </>
      ) : (
        children
      )}
    </button>
  )
  return disabledReason ? <Tooltip label={disabledReason}>{button}</Tooltip> : button
}

/** アイコンだけのボタン。label が読み上げ名とツールチップになる */
export function IconButton({ label, keys, children, variant = "quiet", ...props }: Omit<Props, "size" | "disabledReason"> & { label: string; /** ショートカット */ keys?: string; children: ReactNode }) {
  return (
    <Tooltip label={label} keys={keys}>
      <Button {...props} variant={variant} size="icon" aria-label={label}>
        {children}
      </Button>
    </Tooltip>
  )
}

/** 線を引いてチェックを描く。操作が終わったことをボタン自身で示すときに使う */
export const DrawnCheck = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 16 16" aria-hidden className={cn("size-4", className)}>
    <path d="M3 8.5 6.5 12 13 4.5" pathLength={1} strokeDasharray={1} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="animate-draw" />
  </svg>
)

/**
 * コピー。結果は離れた通知ではなく、押したボタンの上に2秒だけ出す。
 * 2つの文言を同じ場所に重ね、切り替わってもボタンの幅を変えない。
 */
export function CopyButton({ text, children, done = "コピーしました", ...props }: Omit<Props, "onClick" | "children"> & { text: () => string; children: string; done?: string }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle")
  useEffect(() => {
    if (state === "idle") return
    const id = setTimeout(() => setState("idle"), 2000)
    return () => clearTimeout(id)
  }, [state])
  const copy = () => {
    const write = navigator.clipboard?.writeText(text()) ?? Promise.reject()
    write.then(() => setState("done"), () => setState("failed"))
  }
  return (
    <Button {...props} onClick={copy}>
      <Faces show={["idle", "done", "failed"].indexOf(state)} faces={[<><Copy aria-hidden />{children}</>, <><span className="size-4">{state === "done" && <DrawnCheck />}</span>{done}</>, "コピー失敗"]} />
      <span role="status" className="sr-only">{state === "done" ? done : state === "failed" ? "コピー失敗" : ""}</span>
    </Button>
  )
}

/**
 * 長押しで確定するボタン。手袋や不意の接触で押されると困る操作に使う。
 * 途中で離すと取り消す。成立するとチェックを描き、結果を1.5秒出してから元の文言に戻る（CopyButton と同じ）。
 * キーボードは Enter か Space を押し続ける。長押しができない支援技術からの操作（detail が 0 のクリック）は、そのまま確定する。
 */
export function HoldButton({ onConfirm, onSettled, done, className, children, ...props }: Omit<ComponentProps<"button">, "onClick" | "children"> & {
  onConfirm: () => void
  /** 結果の表示が終わったとき。確定するとボタンがなくなる画面では、ここまで残しておく */
  onSettled?: () => void
  children: string
  /** 成立したときの文言。「戻しました」など */
  done: string
}) {
  const [state, setState] = useState<"idle" | "holding" | "done">("idle")
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const byKey = useRef(false)
  const settled = useRef(onSettled)
  settled.current = onSettled
  const finish = () => {
    clearTimeout(timer.current)
    setState("done")
    onConfirm()
    timer.current = setTimeout(() => { setState("idle"); settled.current?.() }, 1500)
  }
  const start = () => {
    if (state !== "idle") return
    setState("holding")
    timer.current = setTimeout(finish, 800)
  }
  const stop = () => { if (state === "holding") { clearTimeout(timer.current); setState("idle") } }
  useEffect(() => () => clearTimeout(timer.current), [])
  const isPress = (e: KeyboardEvent) => e.key === " " || (e.key === "Enter" && !isComposing(e))
  return (
    <button
      type="button"
      {...props}
      data-holding={state === "holding" || undefined}
      data-held={state === "done" || undefined}
      onPointerDown={(e) => { if (e.button === 0) { e.currentTarget.setPointerCapture(e.pointerId); start() } }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onKeyDown={(e) => { if (isPress(e)) { e.preventDefault(); byKey.current = true; if (!e.repeat) start() } }}
      onKeyUp={() => { byKey.current = false; stop() }}
      onBlur={stop}
      onContextMenu={(e) => e.preventDefault()}
      onClick={(e) => { if (e.detail === 0 && !byKey.current && state === "idle") finish() }}
      className={cn("press relative select-none touch-none overflow-hidden whitespace-nowrap rounded-control", className)}
    >
      <span aria-hidden className="hold-fill absolute inset-0" />
      <Faces className="relative" show={state === "done" ? 1 : 0} faces={[children, <><span style={{ width: "1lh", height: "1lh" }} className="shrink-0">{state === "done" && <DrawnCheck className="size-full" />}</span>{done}</>]} />
      <span role="status" className="sr-only">{state === "done" ? done : ""}</span>
    </button>
  )
}

/** 文言を同じ場所に重ね、1つだけ見せる。いちばん長い文言の幅を先に取るので、切り替わってもボタンが動かない */
function Faces({ show, faces, className }: { show: number; faces: ReactNode[]; className?: string }) {
  return (
    <span className={cn("grid", className)}>
      {faces.map((f, i) => <span key={i} aria-hidden={i !== show} className={cn("col-start-1 row-start-1 inline-flex items-center justify-center gap-1", i !== show && "invisible")}>{f}</span>)}
    </span>
  )
}

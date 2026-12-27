import { Maximize2, Minimize2, X } from "lucide-react"
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react"
import { cn } from "@ui/lib/utils"
import { IconButton } from "../button"

export type AndonKind = "stop" | "call" | "setup" | "run" | "off" | "lost"

/** 背景色と文字色の組。文字色は背景に対して読める色で固定し、状態を表すためには変えない */
export const andonSurface: Record<AndonKind, string> = {
  stop: "bg-andon-stop text-andon-light",
  call: "bg-andon-call text-andon-dark",
  setup: "bg-andon-setup text-andon-light",
  run: "bg-andon-run text-andon-light",
  off: "bg-andon-off text-andon-light",
  // 状態がわからない設備は色を付けず、破線で囲む。停止や運転と取り違えないため
  lost: "border-4 border-dashed border-andon-light bg-andon-base text-andon-light",
}

/** 手袋のまま押せる大きさ。HoldButton を現場で使うときにも渡す */
export const andonButton = "h-touch w-full text-touch font-bold"

/** 設備のそばの端末で押すボタン。kind を渡すと、押した後に出る状態と同じ色になる */
export const AndonButton = ({ kind, className, ...props }: ComponentProps<"button"> & { kind?: AndonKind }) => (
  <button type="button" {...props} className={cn(andonButton, "press whitespace-nowrap rounded-control", kind ? andonSurface[kind] : "bg-andon-light text-andon-dark", className)} />
)

const IDLE = 3000

/**
 * 現場表示の画面。余白、ナビ、見出しを置かず、全面を状態の表示に使う。
 * 操作部品は、マウスを動かすかキーを押したときだけ3秒間表示する。Esc で業務画面へ戻る。
 */
export function AndonScreen({ title, back, children }: { title: string; back: string; children: ReactNode }) {
  const root = useRef<HTMLElement>(null)
  const [controls, setControls] = useState(true)
  const [full, setFull] = useState(false)
  useEffect(() => { document.title = title }, [title])
  useEffect(() => {
    let id = setTimeout(() => setControls(false), IDLE)
    const wake = () => { setControls(true); clearTimeout(id); id = setTimeout(() => setControls(false), IDLE) }
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.fullscreenElement) location.hash = back; else wake() }
    const onFull = () => setFull(!!document.fullscreenElement)
    addEventListener("pointermove", wake)
    addEventListener("keydown", onKey)
    document.addEventListener("fullscreenchange", onFull)
    return () => {
      clearTimeout(id)
      removeEventListener("pointermove", wake)
      removeEventListener("keydown", onKey)
      document.removeEventListener("fullscreenchange", onFull)
    }
  }, [back])
  // 全画面を許可しない環境では、ウィンドウの中に表示したまま使える
  const toggle = () => { (document.fullscreenElement ? document.exitFullscreen() : root.current?.requestFullscreen?.())?.catch(() => {}) }
  const leave = () => { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); location.hash = back }
  return (
    <main ref={root} aria-label={title} className={cn("@container-size relative h-dvh overflow-hidden bg-andon-base font-bold", !controls && "cursor-none")}>
      {children}
      <div className={cn("absolute right-4 top-4 flex gap-1 rounded-overlay border border-border-strong bg-raised p-1 font-normal text-text shadow-overlay transition-opacity focus-within:opacity-100", !controls && "opacity-0")}>
        <IconButton label={full ? "全画面を終了" : "全画面で表示"} onClick={toggle}>{full ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}</IconButton>
        <IconButton label="閉じる" onClick={leave}><X aria-hidden /></IconButton>
      </div>
    </main>
  )
}

/**
 * 1台分の状態。背景の色、状態の言葉、経過時間の3つで示す。
 * waiting は、停止してまだ誰も対応していないとき。赤と緑を見分けにくい人にもわかるように、白い枠を付ける。
 * overdue は、そのまま規定時間を過ぎたとき。背景を点滅させる。
 */
export function AndonTile({ kind, name, word, minutes, waiting, overdue }: { kind: AndonKind; name: string; word: string; minutes?: number | null; waiting?: boolean; overdue?: boolean }) {
  return (
    <section aria-label={name} className={cn("flex min-h-0 min-w-0 flex-col justify-between overflow-hidden whitespace-nowrap p-4 transition-colors", andonSurface[kind], kind === "lost" && "p-3", waiting && "border-8 border-andon-light p-2", overdue && "animate-andon-blink")}>
      <div className="text-andon-name">
        <h2>{name}</h2>
        <p>{word}</p>
      </div>
      {minutes != null && (
        <p className="text-right text-andon-name">
          <span className="text-andon-number">{minutes < 1000 ? minutes : Math.floor(minutes / 60)}</span>{minutes < 1000 ? "分" : "時間"}
        </p>
      )}
    </section>
  )
}

import { cn } from "@ui/lib/utils"

/**
 * 変わった桁だけを上下に送る数値。増えたか減ったかが、動いた向きでわかる。
 * 画面の主題となる数値と、現場表示の生産数だけに使う。表の中では使わない。
 */
export function RollingNumber({ children, className }: { children: string; className?: string }) {
  const chars = [...children]
  return (
    <span className={cn("inline-flex whitespace-nowrap", className)}>
      <span className="sr-only">{children}</span>
      {chars.map((c, i) => {
        const key = chars.length - i // 桁が増えても、下の桁の要素を使い続ける
        return /\d/.test(c) ? (
          <span key={key} aria-hidden className="digit"><span style={{ translate: `0 ${-Number(c)}lh` }}>{Array.from({ length: 10 }, (_, n) => <span key={n} className="block">{n}</span>)}</span></span>
        ) : <span key={key} aria-hidden>{c}</span>
      })}
    </span>
  )
}

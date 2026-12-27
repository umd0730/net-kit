import { memo, useId } from "react"
import { formatFixed } from "@ui/lib/format"
import { linear } from "@ui/lib/scale"

export const SIGNAL_HEIGHT = 72
/**
 * 時間軸に並べる測定値。1画素あたり複数の値があるときは、最小から最大までを帯で塗る。
 * 細かい異常が縮小表示で消えるのを防ぐ。
 * 管理値の範囲は面で塗る。どの時刻を見ても、線が面の中にあるか外にあるかで判断できる。外に出た部分は赤くする。
 * labels に右の余白の幅を渡すと、上限と下限の値を、その線と同じ高さに書く。
 */
export const SignalChart = memo(function SignalChart({ from, to, width, sample, low, high, name, labels = 0 }: { from: number; to: number; width: number; sample: (t: number) => number | null; low: number | null; high: number | null; name: string; labels?: number }) {
  const id = useId()
  const n = Math.max(1, Math.floor(width / 2)), dt = (to - from) / n
  let peak = -Infinity, floor = Infinity
  const points = Array.from({ length: n + 1 }, (_, i) => {
    let min = Infinity, max = -Infinity
    for (let k = 0; k < 4; k++) {
      const v = sample(from + (i + k / 4) * dt)
      if (v === null) return null
      if (v < min) min = v
      if (v > max) max = v
    }
    if (min < floor) floor = min
    if (max > peak) peak = max
    return [min, max] as const
  })
  const empty = peak < floor
  if (empty && low === null && high === null) return <svg width={width + labels} height={SIGNAL_HEIGHT} role="img" aria-label={`${name} データなし`} className="block" />
  // 範囲の外側にも余白を取り、外れたときの行き先が見えるようにする
  const top = Math.max(peak, high ?? -Infinity, low ?? -Infinity), bottom = Math.min(floor, low ?? Infinity, high ?? Infinity)
  const y = linear([bottom, top === bottom ? bottom + 1 : top], [SIGNAL_HEIGHT - 14, 14])
  const upper = high === null ? 0 : y(high), lower = low === null ? SIGNAL_HEIGHT : y(low)
  const runs: { i: number; p: readonly [number, number] }[][] = []
  points.forEach((p, i) => { if (!p) return; if (i && points[i - 1]) runs.at(-1)!.push({ i, p }); else runs.push([{ i, p }]) })
  const path = runs.map((r) => `M${r.map(({ i, p }) => `${i * 2} ${y(p[1]).toFixed(1)}`).join("L")}L${[...r].reverse().map(({ i, p }) => `${i * 2} ${y(p[0]).toFixed(1)}`).join("L")}Z`).join("")
  // 外れた時刻は、線が細くても見落とさないように、範囲の外側も塗る。細かく出入りする間は、1つの帯につなげる
  const near = (i: number, f: (p: readonly [number, number]) => boolean) => { for (let k = Math.max(0, i - 4); k <= Math.min(n, i + 4); k++) if (points[k] && f(points[k]!)) return true; return false }
  const spill = points.map((p, i) => !p ? "" : high !== null && near(i, (q) => q[1] > high) ? `M${i * 2} 0h2V${upper}h-2Z` : low !== null && near(i, (q) => q[0] < low) ? `M${i * 2} ${lower}h2V${SIGNAL_HEIGHT}h-2Z` : "").join("")
  const over = high !== null && peak > high, under = low !== null && floor < low
  return (
    <svg width={width + labels} height={SIGNAL_HEIGHT} role="img" aria-label={`${name} ${empty ? "データなし" : `${formatFixed(floor, 2)}から${formatFixed(peak, 2)}`}${low === null ? "" : ` 下限${low}`}${high === null ? "" : ` 上限${high}`}`} className="block">
      {(low !== null || high !== null) && <rect y={upper} width={width} height={Math.max(0, lower - upper)} className="fill-range" />}
      {spill && <path d={spill} className="fill-danger opacity-20" />}
      {([["上限", high], ["下限", low]] as const).map(([word, v]) => v !== null && (
        <g key={word}>
          <line x1="0" x2={width + (labels && 8)} y1={y(v)} y2={y(v)} className="stroke-border-control" />
          {labels > 0 && <text x={width + labels - 16} y={y(v)} dy="0.35em" textAnchor="end" className="fill-text-muted text-axis">{word} {v}</text>}
        </g>
      ))}
      <path d={path} strokeWidth="1.25" strokeLinejoin="round" className="fill-brand stroke-brand" />
      {(over || under) && (
        <>
          <clipPath id={id}>{over && <rect width={width} height={Math.max(0, y(high!))} />}{under && <rect y={y(low!)} width={width} height={SIGNAL_HEIGHT} />}</clipPath>
          <path d={path} clipPath={`url(#${id})`} strokeWidth="2" className="fill-danger stroke-danger" />
        </>
      )}
    </svg>
  )
})

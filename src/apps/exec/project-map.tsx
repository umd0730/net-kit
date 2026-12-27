import { useEffect, useRef, useState } from "react"
import { formatFixed, formatInt } from "@ui/lib/format"
import { useSize } from "@ui/lib/hooks"
import { isComposing } from "@ui/lib/input"
import { fromDay, linear, ticks, toDay } from "@ui/lib/scale"
import { cn } from "@ui/lib/utils"
import { ALERT, gap, margin, type Project } from "./data"
import { FLOOR, percent } from "./rate"

const R = 48, T = 40, B = 32
interface Box { x: number; y: number; w: number; h: number }
interface Label extends Box { text: string; far: boolean }
const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
const textWidth = (t: string) => [...t].reduce((w, c) => w + (c.charCodeAt(0) < 256 ? 8.5 : 14), 0)
const LINE = 20, NEAR = 10

/** 図の中の高さに使う見込み。下限より低い案件は、下の端に置いて数字を添える */
const shownRate = (p: Project) => Math.max(FLOOR, margin(p, "forecast"))

/**
 * 納期と粗利率の分布。円の面積が受注額、縦の線が計画からの動き。
 * 納期が近く、大きく、下がっている案件が、左下の大きな円として見つかる。
 * 目盛りは all（読み込んだ時と今の全案件）が収まる幅にする。1件を直しても、絞り込んでも、ほかの円は動かない。
 */
export function ProjectMap({ projects, all, open, onOpen }: { projects: Project[]; all: Project[]; open: string | null; onOpen: (id: string) => void }) {
  const [ref, { width, height }] = useSize<HTMLDivElement>()
  const [hover, setHover] = useState<string | null>(null)
  const size = `${width}x${height}`, sides = useRef({ size: "", side: new Map<string, number>() })
  const days = all.map((p) => toDay(p.due)), rates = all.flatMap((p) => [margin(p, "plan"), shownRate(p)])
  const from = Math.min(...days) - 12, to = Math.max(...days) + 12
  const scale = ticks(Math.min(0, ...rates), Math.max(...rates), 5), top = scale.values.at(-1)!
  // 左の余白は、いちばん長い目盛りが収まる幅にする
  const L = Math.max(48, ...scale.values.map((v) => `${formatFixed(v, 0)}%`.length * 8 + 16))
  const x = linear([from, to], [L, width - R]), y = linear([scale.values[0], top], [height - B, T])
  const months = Array.from({ length: to - from + 1 }, (_, i) => fromDay(from + i)).filter((d) => d.endsWith("/01"))
  // 月の名前は、隣と重ならない間隔に間引く
  const every = [1, 2, 3, 6, 12, 24].find((n) => (x(30 * n) - x(0)) >= 64) ?? 48
  const named = months.filter((d) => (Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)) - 1) % every === 0)
  const radius = (p: Project) => Math.sqrt(p.amount) * 2.4
  const list = [...projects].sort((a, b) => b.amount - a.amount)
  const focus = projects.find((p) => p.id === hover)
  // 円と線の意味は、見込みと計画がいちばん離れた案件に書く
  const key = [...projects].sort((a, b) => gap(a) - gap(b))[0]
  // 名前は右、左、右下、下、上、右上、左上、左下の順に試し、ほかの円、線、名前といちばん重ならない側に置く。
  // ほかの円のそばは、その円の名前に見えるので避ける。細い線は、文字の縁取りで読めるので少し重なってよい
  const taken: (Box & { id: string; weight: number })[] = projects.flatMap((p) => {
    const cx = x(toDay(p.due)), a = y(shownRate(p)), b = y(margin(p, "plan")), r = radius(p)
    return [{ id: p.id, weight: 1, x: cx - r, y: a - r, w: r * 2, h: r * 2 }, { id: p.id, weight: 0.2, x: cx - 6, y: Math.min(a, b), w: 12, h: Math.abs(a - b) }]
  })
  const labels = new Map(list.map((p) => {
    const cx = x(toDay(p.due)), cy = y(shownRate(p)), r = radius(p)
    // 図が狭く、名前まで入れるとほかの円にかかるときは、案件番号だけにする
    const texts = margin(p, "forecast") < FLOOR ? [`${p.id} ${percent(margin(p, "forecast"))}%`] : gap(p) <= ALERT ? [`${p.id} ${p.name.length > 7 ? `${p.name.slice(0, 6)}…` : p.name}`, p.id] : [p.id]
    // 近くに空きがなければ、離して置き、線で結ぶ
    const around = (text: string, w = textWidth(text)): Label[] => [{ x: cx + r + 6, y: cy - LINE / 2 }, { x: cx - r - 6 - w, y: cy - LINE / 2 }, { x: cx + r * 0.7, y: cy + r * 0.7 + 4 }, { x: cx - w / 2, y: cy + r + 4 }, { x: cx - w / 2, y: cy - r - 4 - LINE }, { x: cx + r * 0.7, y: cy - r * 0.7 - 4 - LINE }, { x: cx - r * 0.7 - w, y: cy - r * 0.7 - 4 - LINE }, { x: cx - r * 0.7 - w, y: cy + r * 0.7 + 4 }].map((b) => ({ ...b, w, h: LINE, text, far: false }))
    const away = (text: string, w = textWidth(text)): Label[] => [24, 48, 72, 96].flatMap((d) => [[0, -1], [0, 1], [0.7, -0.7], [-0.7, -0.7], [0.7, 0.7], [-0.7, 0.7]].map(([dx, dy]) => ({ x: cx + dx * (r + d) - (dx > 0 ? 0 : dx < 0 ? w : w / 2), y: cy + dy * (r + d) - LINE / 2, w, h: LINE, text, far: true })))
    const blocked = (b: Box) => taken.some((t) => t.id !== p.id && t.weight === 1 && overlap(b, t))
    const cost = (b: Label) => (b.far ? 500 : 0) + (blocked(b) ? 1500 : 0) + taken.reduce((n, t) => n + overlap(b, t.id === p.id || t.weight < 1 ? t : { x: t.x - NEAR, y: t.y - NEAR, w: t.w + NEAR * 2, h: t.h + NEAR * 2 }) * t.weight, 0) + (b.x < L || b.x + b.w > width - 16 || b.y < T - 16 || b.y + LINE > height - B ? 1e6 : 0)
    const places = [...texts.flatMap((t) => around(t)), ...away(texts.at(-1)!)].map((b, side) => ({ ...b, side })), first = places.reduce((a, b) => (cost(b) < cost(a) ? b : a))
    // 詳細を開いて値を動かす間は、大きく重ならない限り、名前を同じ側に置いたままにする。ほかの円か名前に少しでも重なれば動かす
    const before = open && sides.current.size === size ? places[sides.current.side.get(p.id) ?? -1] : undefined
    const best = before && !blocked(before) && !(before.far && !first.far) && cost(before) < cost(first) + 800 ? before : first
    taken.push({ ...best, id: p.id, weight: 1 })
    return [p.id, best] as const
  }))
  useEffect(() => { sides.current = { size, side: new Map([...labels].map(([id, b]) => [id, b.side])) } })
  // 線の端の意味も、ほかの線と名前に重ならない側に書く。どこに置いても重なるときは出さない
  const note = (text: string, at: [number, number][]) => {
    const w = text.length * 12, cost = ([bx, by]: [number, number]) => taken.reduce((n, t) => n + overlap({ x: bx, y: by, w, h: 16 }, t), 0) + (bx < 8 || bx + w > width - 16 || by + 16 > height - B ? 1e6 : 0)
    const [bx, by] = at.reduce((a, b) => (cost(b) < cost(a) ? b : a))
    if (cost([bx, by]) > 48) return null
    return <text x={bx} y={by + 8} dy="0.35em" paintOrder="stroke" strokeWidth="4" className="fill-text-muted stroke-surface text-axis">{text}</text>
  }
  return (
    <div ref={ref} className="relative min-h-0 flex-1 overflow-hidden">
      {width > 0 && height > 0 && (
        <>
          <svg width={width} height={height} role="group" aria-label="納期と粗利率の分布" className="morph block">
            {scale.values.map((v) => <g key={v}><line x1={L} x2={width - 16} y1={y(v)} y2={y(v)} className={v === 0 ? "stroke-border-control" : "stroke-border"} /><text x={L - 8} y={y(v)} dy="0.35em" textAnchor="end" className="fill-text-muted text-axis">{formatFixed(v, 0)}%</text></g>)}
            {named.map((d) => <g key={d}><line x1={x(toDay(d))} x2={x(toDay(d))} y1={T} y2={height - B} className="stroke-border" />{x(toDay(d)) + 56 <= width && <text x={x(toDay(d)) + 4} y={height - 12} className="fill-text-muted text-axis">{d.slice(0, 7)}</text>}</g>)}
            <text x="8" y="20" className="fill-text-muted text-axis">粗利率</text>
            <text x={width - 16} y="20" textAnchor="end" className="fill-text-muted text-axis">円の面積は受注額、横位置は納期</text>
            {list.map((p) => {
              const cx = x(toDay(p.due)), low = gap(p) <= ALERT, on = p.id === open, r = radius(p), label = labels.get(p.id)!
              return (
                // ui-original: 分布図の点。位置が納期と粗利率、大きさが受注額を表す
                <g
                  key={p.id} role="button" tabIndex={0} aria-pressed={on} data-opened={on ? "" : undefined} aria-label={`${p.name} 粗利率の見込み${percent(margin(p, "forecast"))}%`}
                  onClick={() => onOpen(p.id)} onKeyDown={(e) => { if (!isComposing(e) && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onOpen(p.id) } }}
                  onPointerEnter={() => setHover(p.id)} onPointerLeave={() => setHover(null)} onFocus={(e) => { if (e.currentTarget.matches(":focus-visible")) setHover(p.id) }} onBlur={() => setHover(null)}
                  className={cn("cursor-pointer transition-opacity", hover && hover !== p.id && "opacity-40")}
                >
                  <circle cx={cx} cy={y(shownRate(p))} r={r} fillOpacity="0.24" strokeWidth={on ? 3 : 1.5} className={low ? "fill-danger stroke-danger" : on ? "fill-brand stroke-brand" : "fill-text-muted stroke-text-muted"} />
                  <path d={`M${cx - 6} ${y(margin(p, "plan"))}h12M${cx} ${y(margin(p, "plan"))}V${y(shownRate(p))}`} strokeWidth="2" className={low ? "stroke-danger" : "stroke-text-muted"} />
                  {label.far && <line x1={cx} y1={y(shownRate(p)) + Math.sign(label.y - y(shownRate(p))) * r} x2={Math.min(label.x + label.w, Math.max(label.x, cx))} y2={label.y < y(shownRate(p)) ? label.y + LINE : label.y} className="stroke-border-control" />}
                  <text x={label.x} y={label.y + LINE / 2} dy="0.35em" paintOrder="stroke" strokeWidth="4" className={cn("stroke-surface text-body", on ? "fill-text font-bold" : "fill-text")}>{label.text}</text>
                                  </g>
              )
            })}
            {key && gap(key) < 0 && (() => {
              const cx = x(toDay(key.due)), a = y(shownRate(key)), b = y(margin(key, "plan")), r = radius(key)
              return <g className="pointer-events-none">{note("計画", [[cx + 12, b - 8], [cx - 36, b - 8], [cx - 12, b - 24]])}{note("見込み", [[cx - 18, a + r + 8], [cx - 18, a - r - 24], [cx - r - 44, a - 8], [cx + 10, a - r - 20], [cx - 46, a - r - 20], [cx - 18, a - r - 44]])}</g>
            })()}
          </svg>
          {focus && (
            <div role="status" style={{ top: Math.max(8, y(shownRate(focus)) - 40), ...(x(toDay(focus.due)) > width / 2 ? { right: width - x(toDay(focus.due)) + radius(focus) + 12 } : { left: x(toDay(focus.due)) + radius(focus) + 56 }) }} className="pointer-events-none absolute max-w-field-lg rounded-overlay border border-border-strong bg-raised px-3 py-2 shadow-overlay">
              <p className="font-bold">{focus.name}</p>
              <p>粗利率 {percent(margin(focus, "forecast"))}%　計画 {formatFixed(margin(focus, "plan"), 1)}%</p>
              <p>受注額 {formatInt(focus.amount)}百万円　納期 {focus.due}</p>
            </div>
          )}
        </>
      )}
    </div>
  )
}

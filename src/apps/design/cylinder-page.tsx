import { Pause, Play } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useActions } from "@ui/layout/commands"
import { Page, Section } from "@ui/layout/page"
import { Button, IconButton } from "@ui/button"
import { Field, FieldGrid } from "@ui/field"
import { HistoryButtons } from "@ui/history"
import { NumberInput, scrub, stepBy } from "@ui/input"
import { Segmented } from "@ui/segmented"
import { undo, useToast } from "@ui/toast"
import { startDrag } from "@ui/lib/drag"
import { formatFixed, formatInt } from "@ui/lib/format"
import { useIsWide, useWidth } from "@ui/lib/hooks"
import { linear } from "@ui/lib/scale"
import { cn } from "@ui/lib/utils"
import { calculate, rangeError, ranges, type Candidate, type Conditions, type NumericKey } from "./cylinder"
import { CylinderDrawing } from "./drawing"
import { cylinderDefaults, useDesign, useDesignKeys } from "./store"

const keys = Object.keys(ranges) as NumericKey[]

export function CylinderPage() {
  const { history: h, cylinder: { c, picked }, setCylinder, add } = useDesign()
  useDesignKeys()
  const wide = useIsWide()
  const toast = useToast()
  const set = (patch: Partial<Conditions>, tag?: string) => setCylinder((s) => ({ ...s, c: { ...s.c, ...patch } }), tag)
  const [focus, setFocus] = useState<NumericKey | null>(null)
  const form = useRef<HTMLFormElement>(null)

  const errors = Object.fromEntries(keys.map((k) => [k, k === "friction" && c.vertical ? undefined : rangeError(k, c[k])])) as Record<NumericKey, string | undefined>
  const hasError = keys.some((k) => errors[k])
  // 計算できない入力の間は、直前の結果を残す
  const [valid, setValid] = useState(c)
  useEffect(() => { if (!hasError) setValid(c) }, [c, hasError])
  const v = hasError ? valid : c
  const r = calculate({ ...v, friction: v.friction ?? 0 } as Parameters<typeof calculate>[0])
  const auto = r.candidates.find((x) => x.ok) ?? r.candidates.at(-1)!
  const selected = r.candidates.find((x) => x.bore === picked) ?? auto

  /* 動作の再生。時刻を1つ持ち、図とグラフの両方をその時刻に合わせる */
  const duration = v.time!, peak = (2 * v.stroke!) / duration
  const [t, setT] = useState<number | null>(null)
  const [playing, setPlaying] = useState(false)
  useEffect(() => {
    if (!playing) return
    let frame = 0
    const start = performance.now()
    const tick = (now: number) => {
      const s = (now - start) / 1000
      if (s > duration + 0.4) { setPlaying(false); setT(null); return }
      setT(Math.min(duration, s))
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playing, duration])
  const stop = () => { setPlaying(false); setT(null) }
  const position = t === null ? 1 : (t / duration) ** 2

  const field = (k: NumericKey) => (
    <Field key={k} label={ranges[k].label} error={errors[k]} labelProps={scrub(c[k], (x) => set({ [k]: x }, k), ranges[k], h.seal)}>
      {(p) => <NumberInput {...p} data-field={k} unit={ranges[k].unit} limits={ranges[k]} value={c[k]} onChange={(x) => set({ [k]: x }, k)} onFocus={() => { stop(); setFocus(k) }} onBlur={() => { setFocus(null); h.seal() }} />}
    </Field>
  )
  const addPart = () => {
    add({ unit: "ワーク搬入ユニット", name: `エアシリンダ 内径${selected.bore} ストローク${v.stroke}`, model: `ACX${selected.bore}-${v.stroke}`, supplier: "東和機工", qty: 1, price: 8200 + selected.bore * 140 + v.stroke! * 6, due: "2027/01/29", quote: "見積前" })
    toast(`内径${selected.bore}を部品表に追加しました`, undo(h.undo), { label: "部品表を開く", onClick: () => { location.hash = "design-parts" } })
  }
  useActions([
    { id: "cyl-play", name: "動きを再生", run: () => setPlaying(true) },
    { id: "cyl-turn", name: c.vertical ? "取付方向を水平にする" : "取付方向を垂直にする", run: () => set({ vertical: !c.vertical }) },
    { id: "cyl-auto", name: "条件に合う最小の内径を選ぶ", run: () => setCylinder((s) => ({ ...s, picked: null })) },
    { id: "cyl-reset", name: "条件を初期値に戻す", run: () => setCylinder(() => cylinderDefaults) },
  ])

  const steps: [string, string, string][] = [
    ["加速に必要な力", `${v.mass} × 2 × ${v.stroke} ÷ ${v.time}² ÷ 1000`, formatInt(r.inertia)],
    v.vertical ? ["持ち上げに必要な力", `${v.mass} × 9.81`, formatInt(r.hold)] : ["摩擦に抗する力", `${v.mass} × 9.81 × ${v.friction}`, formatInt(r.hold)],
    ["必要推力", `${formatInt(r.inertia)} + ${formatInt(r.hold)}`, formatInt(r.required)],
    [`内径${selected.bore}の推力`, `π ÷ 4 × ${selected.bore}² × ${v.pressure}`, formatInt(selected.force)],
  ]

  return (
    <Page
      title="シリンダ選定"
      actions={<><HistoryButtons history={h} /><Button variant="primary" onClick={addPart} disabledReason={hasError ? "入力エラーを直してください" : selected.ok ? undefined : "推力が不足しています"}>部品表に追加</Button></>}
    >
      <div className="flex min-w-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden">
        <div style={wide ? { flex: "2 0 0", minWidth: 304 } : undefined} className="flex h-palette shrink-0 flex-col border-border md:h-auto md:border-r">
          <div className="flex items-center gap-2 p-3">
            <Segmented label="取付方向" value={c.vertical ? "v" : "h"} onChange={(x) => set({ vertical: x === "v" })} options={[{ value: "h", label: "水平" }, { value: "v", label: "垂直" }]} />
            <IconButton label={playing ? "止める" : "動きを再生"} onClick={() => (playing ? stop() : setPlaying(true))}>{playing ? <Pause aria-hidden /> : <Play aria-hidden />}</IconButton>
          </div>
          <CylinderDrawing
            c={v} bore={selected.bore} focus={focus} position={position}
            onStroke={(x) => { stop(); set({ stroke: x }, "drag") }} onStrokeEnd={h.seal}
            onField={(k) => { const el = form.current?.querySelector<HTMLInputElement>(`[data-field="${k}"]`); el?.focus(); el?.select() }}
          />
        </div>
        <div style={wide ? { flex: "3 1 0" } : undefined} className="flex min-w-0 flex-col gap-8 border-border p-6 md:overflow-y-auto md:border-r">
          <Candidates list={r.candidates} limit={v.limit!} selected={selected.bore} onPick={(bore) => setCylinder((s) => ({ ...s, picked: bore }))} onLimit={(x) => set({ limit: x }, "limit")} onLimitEnd={h.seal} />
          <Speed duration={duration} peak={peak} stroke={v.stroke!} mass={v.mass!} t={t} onT={(x) => { setPlaying(false); setT(x) }} />
        </div>
        <form ref={form} className="flex shrink-0 flex-col gap-8 p-6 md:w-pane md:overflow-y-auto" onSubmit={(e) => e.preventDefault()}>
          <FieldGrid columns={2}>{keys.filter((k) => k !== "friction" || !c.vertical).map(field)}</FieldGrid>
          <Section title="推力の計算" actions={<span className="text-text-muted">N</span>}>
            <dl>
              {steps.map(([name, formula, result], i) => (
                <div key={i} className={cn("flex flex-wrap justify-between border-t border-border py-2", i === 2 && "border-border-strong")}>
                  <dt className={cn(i >= 2 && "font-bold")}>{name}</dt><dd className={cn(i >= 2 && "font-bold")}>{result}</dd>
                  <dd className="w-full text-text-muted">{formula}</dd>
                </div>
              ))}
            </dl>
          </Section>
        </form>
      </div>
    </Page>
  )
}

const MAX = 150
/** 候補の内径。棒が上限線を越えなければ使える。線を左右に動かすと、使える内径がその場で変わる */
function Candidates({ list, limit, selected, onPick, onLimit, onLimitEnd }: { list: Candidate[]; limit: number; selected: number; onPick: (bore: number) => void; onLimit: (v: number) => void; onLimitEnd: () => void }) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const NAME = 56, RATIO = 72, FORCE = 80, AIR = 96, VALUES = RATIO + FORCE + AIR
  const w = Math.max(40, width - NAME - VALUES), x = linear([0, MAX], [0, w])
  const pick = (d: number) => { const i = list.findIndex((c) => c.bore === selected) + d; if (list[i]) { onPick(list[i].bore); requestAnimationFrame(() => document.getElementById(`bore-${list[i].bore}`)?.focus()) } }
  return (
    <div ref={ref}>
      <div className="flex h-row items-center border-b border-border-strong text-text-muted">
        <span style={{ width: NAME }} className="pl-2">内径</span><span style={{ width: w }} />
        <span style={{ width: RATIO }} className="text-right">負荷率 %</span><span style={{ width: FORCE }} className="text-right">推力 N</span><span style={{ width: AIR }} className="pr-2 text-right">空気 L/往復</span>
      </div>
      <div className="relative">
        {/* 候補の選択と負荷率の図を1つにする。棒の行を押すと、その内径に決まる */}
        <div role="radiogroup" aria-label="候補の内径">
          {list.map((c) => {
            const on = c.bore === selected
            return (
              <button
                key={c.bore} id={`bore-${c.bore}`} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1}
                aria-label={`内径${c.bore} 負荷率${formatFixed(c.ratio, 0)}% ${c.ok ? "適合" : "推力不足"}`}
                onClick={() => onPick(c.bore)} onKeyDown={(e) => { const d = { ArrowDown: 1, ArrowUp: -1 }[e.key]; if (d) { e.preventDefault(); pick(d) } }}
                className={cn("focus-inset flex h-row w-full items-center border-b border-border text-left transition-colors", on ? "bg-selected" : "hover:bg-hover", !c.ok && "text-text-muted")}
              >
                <span style={{ width: NAME }} className={cn("shrink-0 pl-2", on && "font-bold")}>{c.bore}</span>
                <svg width={w} height="36" aria-hidden className="morph shrink-0">
                  <rect y="10" width={Math.min(w, x(c.ratio))} height="16" className={on ? "fill-brand" : c.ok ? "fill-border-control" : "fill-border-strong"} />
                </svg>
                <span style={{ width: RATIO }} className={cn("text-right", on && "font-bold")}>{formatFixed(c.ratio, 0)}</span><span style={{ width: FORCE }} className="text-right">{formatInt(c.force)}</span><span style={{ width: AIR }} className="pr-2 text-right">{formatFixed(c.air, 1)}</span>
              </button>
            )
          })}
        </div>
        {/* 図の中の上限線をつかんで動かす。すべての棒と見比べながら決める */}
        <span
          role="slider" tabIndex={0} aria-label="負荷率の上限" aria-valuenow={limit} aria-valuemin={ranges.limit.min} aria-valuemax={ranges.limit.max} aria-valuetext={`${limit}%`}
          style={{ left: NAME + x(limit) - 8 }}
          onPointerDown={(e) => { const from = limit; e.preventDefault(); startDrag(e, { threshold: 0, onMove: ({ dx }) => onLimit(stepBy(x.invert(x(from) + dx), 0, ranges.limit)), onEnd: onLimitEnd, onCancel: () => { onLimit(from); onLimitEnd() } }) }}
          onKeyDown={(e) => { const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key]; if (d) { e.preventDefault(); onLimit(stepBy(limit, d, ranges.limit)) } }}
          className="group/limit absolute bottom-0 top-0 flex w-4 cursor-ew-resize touch-none justify-center"
        >
          <span className="h-full border-l-2 border-text transition-colors group-hover/limit:border-brand" />
          <span className="absolute top-full mt-1 whitespace-nowrap rounded-control border border-border-strong bg-raised px-2 shadow-control">上限 {limit}%</span>
        </span>
      </div>
    </div>
  )
}

const above = (v: number, list: number[]) => list.find((x) => v <= x) ?? v
/** 速度の変化。なぞると、図のワークがその時刻の位置へ動く。目盛りは段階で決め、条件を変えたときの傾きの違いが形に出るようにする */
function Speed({ duration, peak, stroke, mass, t, onT }: { duration: number; peak: number; stroke: number; mass: number; t: number | null; onT: (t: number | null) => void }) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const H = 152, BASE = H - 20, L = 80
  const longest = above(duration, [0.5, 1, 2, 5, 10, 20, 60]), fastest = above(peak, [200, 500, 1000, 2000, 5000, 10000])
  const x = linear([0, longest], [L, width - 8]), y = linear([0, fastest], [BASE, 8])
  const at = t ?? duration
  return (
    <div className="pt-6">
      <dl className="grid grid-cols-4 gap-4 pb-2">
        {([["時刻", formatFixed(at, 2), "s"], ["位置", formatInt(stroke * (at / duration) ** 2), "mm"], ["速度", formatInt((peak * at) / duration), "mm/s"], ["運動エネルギー", formatFixed(0.5 * mass * ((peak * at) / duration / 1000) ** 2, 1), "J"]] as const).map(([name, value, unit]) => (
          <div key={name} className="whitespace-nowrap"><dt className="text-text-muted">{name}</dt><dd><span className="text-heading font-bold">{value}</span> {unit}</dd></div>
        ))}
      </dl>
      <div ref={ref}>
        {width > 0 && (
          <svg
            width={width} height={H} role="img" aria-label={`速度の変化。終端で${formatInt(peak)} mm/s`} className="block cursor-crosshair touch-none"
            onPointerMove={(e) => onT(Math.min(duration, Math.max(0, x.invert(e.clientX - e.currentTarget.getBoundingClientRect().left))))} onPointerLeave={() => onT(null)}
          >
            {[fastest, fastest / 2, 0].map((v) => <g key={v}><line x1={L} x2={width - 8} y1={y(v)} y2={y(v)} className={v ? "stroke-border" : "stroke-border-control"} /><text x={L - 8} y={y(v)} dy="0.35em" textAnchor="end" className="fill-text-muted text-axis">{v === fastest ? `${formatInt(v)} mm/s` : formatInt(v)}</text></g>)}
            {[0, longest / 2, longest].map((v, i) => <text key={v} x={x(v)} y={H - 4} textAnchor={(["start", "middle", "end"] as const)[i]} className="fill-text-muted text-axis">{v}{i === 2 && " s"}</text>)}
            <path d={`M${x(0)} ${BASE}L${x(duration)} ${y(peak)}V${BASE}Z`} className="fill-selected" />
            <path d={`M${x(0)} ${BASE}L${x(duration)} ${y(peak)}`} strokeWidth="2" className="stroke-brand" />
            <text x={(x(0) + x(duration)) / 2 - 12} y={y(peak / 2) - 8} textAnchor="end" className="fill-brand text-body font-bold">速度</text>
            <line x1={x(at)} x2={x(at)} y1="0" y2={BASE} className="stroke-text" />
            <circle cx={x(at)} cy={y((peak * at) / duration)} r="4" strokeWidth="2" className="fill-brand stroke-surface" />
          </svg>
        )}
      </div>
    </div>
  )
}

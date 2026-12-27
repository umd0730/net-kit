import { cn } from "@ui/lib/utils"
import { CheckMark } from "./checkbox"

/** 決まった順に進む仕事の現在地。済んだ段階はチェック、今の段階は太字、これからの段階は空の丸 */
export function Steps({ label, steps, current, onPick }: { label: string; steps: { name: string; note?: string }[]; /** 今の段階。steps.length なら、すべて済み */ current: number; onPick?: (i: number) => void }) {
  return (
    <ol aria-label={label} className="flex w-full">
      {steps.map((s, i) => {
        const done = i < current, now = i === current
        const body = (
          <>
            {done ? <CheckMark checked /> : <span aria-hidden className={cn("flex size-check shrink-0 items-center justify-center rounded-full border", now ? "border-brand text-brand" : "border-border-control")}>{now && <span className="size-2 rounded-full bg-current" />}</span>}
            <span className={cn("pt-1", now ? "font-bold" : !done && "text-text-muted")}>{s.name}</span>
            <span className="min-h-lh text-text-muted">{s.note}</span>
          </>
        )
        return (
          <li key={s.name} aria-current={now ? "step" : undefined} className="relative flex flex-1 flex-col">
            {i < steps.length - 1 && <span aria-hidden style={{ top: "calc(var(--size-check) / 2)" }} className={cn("absolute left-6 right-1 border-t", done ? "border-text" : "border-border-strong")} />}
            {onPick ? <button type="button" onClick={() => onPick(i)} className="flex flex-col items-start rounded-control text-left">{body}</button> : body}
          </li>
        )
      })}
    </ol>
  )
}

import { useState } from "react"
import { isComposing } from "@ui/lib/input"
import { Button } from "./button"
import { Input } from "./input"

export interface Activity { date: string; author: string; /** 書いた文 */ text?: string; /** 値の変化。自動で残る記録 */ change?: { name: string; from: string; to: string } }

/** 書きかけの文。ほかの対象や画面へ移って戻るまで残す */
const drafts = new Map<string, string>()

/** 1件についてのやり取りと変更の記録。新しいものを上に置く。onAdd を渡すと記入欄が付く。keep に対象の番号を渡すと、書きかけの文が対象ごとに残る */
export function ActivityList({ label, items, onAdd, keep }: { label: string; keep?: string; items: Activity[]; onAdd?: (text: string) => void }) {
  const [text, setDraft] = useState(() => (keep && drafts.get(keep)) || "")
  const setText = (t: string) => { setDraft(t); if (keep) drafts.set(keep, t) }
  const submit = () => { const t = text.trim(); if (t) { onAdd!(t); setText("") } }
  return (
    <div className="w-full">
      {onAdd && (
        <form className="flex gap-2 pb-3" onSubmit={(e) => { e.preventDefault(); submit(); e.currentTarget.querySelector("input")?.focus() }}>
          <Input aria-label={`${label}を記入`} data-idle={text ? undefined : ""} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && isComposing(e)) e.preventDefault() }} />
          <Button type="submit" disabled={!text.trim()}>追加</Button>
        </form>
      )}
      {items.length === 0 && <p className="text-text-muted">まだ記入がありません</p>}
      <ul>
        {items.map((a, i) => (
          <li key={i} className="border-t border-border py-2">
            <span className="flex justify-between gap-4"><b>{a.author}</b><time className="text-text-muted">{a.date}</time></span>
            {a.change ? <p><span className="text-text-muted">{a.change.name}</span> {a.change.from} → {a.change.to}</p> : <p>{a.text}</p>}
          </li>
        ))}
      </ul>
    </div>
  )
}

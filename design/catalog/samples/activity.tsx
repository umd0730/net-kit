import { useState } from "react"
import { ActivityList, type Activity } from "@ui/activity"
import { formatDate } from "@ui/lib/format"

const initial: Activity[] = [
  { date: "2026/12/18", author: "佐々木", change: { name: "納期", from: "2027/02/10", to: "2027/02/26" } },
  { date: "2026/12/18", author: "佐々木", text: "外注先を1社追加し、配線工事の遅れを取り戻す。追加費用は8百万円。" },
  { date: "2026/12/04", author: "中村", text: "客先の設計変更で、安全柵の範囲が広がった。" },
]

export default function ActivitySample() {
  const [log, setLog] = useState(initial)
  const add = (text: string) => setLog([{ date: formatDate(new Date()), author: "自分", text }, ...log])
  return <div className="w-dialog max-w-full"><ActivityList label="経緯" items={log} onAdd={add} /></div>
}

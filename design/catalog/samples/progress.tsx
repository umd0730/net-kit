import { useEffect, useState } from "react"
import { Button } from "@ui/button"
import { Progress } from "@ui/progress"

const TOTAL = 1284

export default function ProgressSample() {
  const [count, setCount] = useState(0)
  const [running, setRunning] = useState(false)
  const start = () => { setCount(0); setRunning(true) }
  const cancel = () => { setRunning(false); setCount(0) }
  useEffect(() => {
    if (!running) return
    if (count >= TOTAL) { setRunning(false); return }
    const id = setTimeout(() => setCount(Math.min(TOTAL, count + 37)), 100)
    return () => clearTimeout(id)
  }, [running, count])
  return (
    <div className="flex w-dialog max-w-full items-end gap-4">
      <div className="min-w-0 flex-1"><Progress label="取得値をExcelに出力" value={count} max={TOTAL} onCancel={running ? cancel : undefined} /></div>
      <Button disabled={running} onClick={start}>Excelに出力</Button>
    </div>
  )
}

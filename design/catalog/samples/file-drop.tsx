import { useEffect, useRef, useState } from "react"
import { FileDrop, type Attachment } from "@ui/file-drop"

const LIMIT = 20_000_000
const initial: Attachment[] = [
  { id: "a", name: "KT-1101_直動ガイド取付図.pdf", size: 1_840_000, progress: 1 },
  { id: "b", name: "ワーク搬入ユニット_組立図_第3版_客先承認済み.dwg", size: 14_600_000, progress: 0.42, error: "送信に失敗しました", retry: true },
]

export default function FileDropSample() {
  const [files, setFiles] = useState(initial)
  const serial = useRef(0)
  const patch = (id: string, p: Partial<Attachment>) => setFiles((l) => l.map((f) => (f.id === id ? { ...f, ...p } : f)))
  const add = (added: File[]) => setFiles((l) => [
    ...l,
    ...added.map((f) => ({ id: `n${serial.current++}`, name: f.name, size: f.size, progress: 0, error: f.size > LIMIT ? "20 MBを超えています" : undefined })),
  ])

  // 送信は見本用。実際には、通信の進み具合を progress に渡す
  const busy = files.some((f) => f.progress < 1 && !f.error)
  useEffect(() => {
    if (!busy) return
    const step = (f: Attachment) => (f.progress < 1 && !f.error ? { ...f, progress: Math.min(1, f.progress + 0.08) } : f)
    const id = setInterval(() => setFiles((l) => l.map(step)), 120)
    return () => clearInterval(id)
  }, [busy])

  return (
    <div className="w-dialog max-w-full">
      <FileDrop
        label="図面を追加" files={files} onAdd={add}
        onRemove={(id) => setFiles((l) => l.filter((f) => f.id !== id))}
        onRetry={(id) => patch(id, { progress: 0, error: undefined })}
      />
    </div>
  )
}

import { Button } from "@ui/button"
import { HistoryButtons } from "@ui/history"
import { undo, useToast } from "@ui/toast"
import { useHistory } from "@ui/lib/hooks"

export default function ToastSample() {
  const toast = useToast()
  const h = useHistory(["直動ガイド", "光電センサ", "ロードセル"]) // Ctrl+Z と Ctrl+Shift+Z も使えるようになる
  const [last] = h.value.slice(-1)
  const remove = () => { h.set((l) => l.slice(0, -1)); toast(`${last}を削除しました`, undo(h.undo)) }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button onClick={remove} disabled={!last}>最後の行を削除</Button>
      <HistoryButtons history={h} />
      <span className="px-2">{h.value.join("、") || "部品がありません"}</span>
    </div>
  )
}

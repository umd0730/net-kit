import { Redo2, Undo2 } from "lucide-react"
import { IconButton } from "./button"

/** 元に戻す、やり直す。編集できる画面では、操作の並びの左端に必ず置く */
export function HistoryButtons({ history: h }: { history: { undo: () => void; redo: () => void; canUndo: boolean; canRedo: boolean } }) {
  return (
    <span className="flex">
      <IconButton label="元に戻す" keys="mod+z" disabled={!h.canUndo} onClick={h.undo}><Undo2 aria-hidden /></IconButton>
      <IconButton label="やり直す" keys="mod+shift+z" disabled={!h.canRedo} onClick={h.redo}><Redo2 aria-hidden /></IconButton>
    </span>
  )
}

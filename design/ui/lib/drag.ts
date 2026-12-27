import type { PointerEvent as ReactPointerEvent } from "react"

interface Drag { dx: number; dy: number; x: number; y: number; event: PointerEvent }

/**
 * ポインタのドラッグ。要素の外へ出ても追い続ける。
 * 3px動くまでは押しただけとみなし、onStart を呼ばない。Esc で onCancel を呼んで終わる。
 */
export function startDrag(e: ReactPointerEvent<Element>, { onStart, onMove, onEnd, onCancel, threshold = 3 }: {
  onStart?: () => void
  onMove: (d: Drag) => void
  onEnd?: (moved: boolean) => void
  onCancel?: () => void
  threshold?: number
}) {
  if (e.button !== 0) return
  const [x0, y0] = [e.clientX, e.clientY]
  let moved = threshold === 0
  if (moved) onStart?.()
  const move = (m: PointerEvent) => {
    const dx = m.clientX - x0, dy = m.clientY - y0
    if (!moved) {
      if (Math.hypot(dx, dy) < threshold) return
      moved = true
      onStart?.()
    }
    onMove({ dx, dy, x: m.clientX, y: m.clientY, event: m })
  }
  const stop = () => {
    removeEventListener("pointermove", move)
    removeEventListener("pointerup", up)
    removeEventListener("pointercancel", cancel)
    removeEventListener("keydown", key, true)
    document.documentElement.style.removeProperty("cursor")
    document.documentElement.style.removeProperty("user-select")
  }
  const up = () => { stop(); onEnd?.(moved) }
  const cancel = () => { stop(); onCancel ? onCancel() : onEnd?.(moved) }
  const key = (k: KeyboardEvent) => { if (k.key === "Escape") { k.stopPropagation(); k.preventDefault(); cancel() } }
  document.documentElement.style.setProperty("user-select", "none")
  document.documentElement.style.setProperty("cursor", getComputedStyle(e.currentTarget).cursor)
  addEventListener("pointermove", move)
  addEventListener("pointerup", up)
  addEventListener("pointercancel", cancel)
  addEventListener("keydown", key, true)
}

import { X } from "lucide-react"
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react"
import { onHistoryChange } from "@ui/lib/hooks"
import { Button, IconButton } from "./button"

const UNDO = "元に戻す"
interface Action { label: string; onClick: () => void }
interface Toast { id: number; message: string; actions: Action[] }
const Context = createContext<(message: string, ...actions: Action[]) => void>(() => {})
export const useToast = () => useContext(Context)
/** 取り消しを付けるときの指定。useHistory の undo を渡す。Ctrl+Z でも同じ取り消しになる。次の変更をすると通知は閉じ、別の操作を戻すことはない */
export const undo = (onClick: () => void) => ({ label: UNDO, onClick })

/** 操作の結果を知らせる。同時に1件だけ表示し、8秒で閉じる。触れている間は閉じない */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null)
  const [held, setHeld] = useState(false)
  const notify = useCallback((message: string, ...actions: Action[]) => { setHeld(false); setToast({ id: Date.now(), message, actions }) }, [])
  useEffect(() => onHistoryChange(() => setToast((t) => (t?.actions.some((a) => a.label === UNDO) ? null : t))), [])
  useEffect(() => {
    if (!toast || held) return
    const t = setTimeout(() => setToast(null), 8000)
    return () => clearTimeout(t)
  }, [toast, held])
  return (
    <Context.Provider value={notify}>
      {children}
      <div role="status" className="pointer-events-none fixed inset-x-4 bottom-6 z-toast flex justify-center">
        {toast && (
          <div
            key={toast.id}
            onPointerEnter={() => setHeld(true)}
            onPointerLeave={() => setHeld(false)}
            onFocus={() => setHeld(true)}
            onBlur={() => setHeld(false)}
            className="pointer-events-auto flex animate-rise items-center gap-3 rounded-overlay border border-border-strong bg-raised py-2 pl-4 pr-2 shadow-overlay"
          >
            <p>{toast.message}</p>
            {toast.actions.map((a) => <Button key={a.label} onClick={() => { a.onClick(); setToast(null) }}>{a.label}</Button>)}
            <IconButton label="閉じる" onClick={() => setToast(null)}><X aria-hidden /></IconButton>
          </div>
        )}
      </div>
    </Context.Provider>
  )
}

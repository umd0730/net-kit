import { useState } from "react"
import { Button } from "@ui/button"
import { Dialog } from "@ui/dialog"

export default function DialogSample() {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  return (
    <>
      <Button onClick={() => setOpen(true)}>部品表を削除</Button>
      <Dialog
        open={open} onOpenChange={setOpen} title="部品表を削除"
        footer={<><Button onClick={close}>キャンセル</Button><Button variant="danger" onClick={close}>削除</Button></>}
      >
        <p>「圧入ユニット」の部品4件を削除します。この操作は元に戻せません。</p>
      </Dialog>
    </>
  )
}

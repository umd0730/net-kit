import { Settings2 } from "lucide-react"
import { useState } from "react"
import { Button, IconButton } from "@ui/button"

export default function ButtonSample() {
  const [saving, setSaving] = useState(false)
  const save = () => { setSaving(true); setTimeout(() => setSaving(false), 1200) }
  return (
    <>
      <Button variant="primary" loading={saving} onClick={save}>保存</Button>
      <Button>見積を依頼</Button>
      <Button variant="quiet">キャンセル</Button>
      <Button variant="danger">削除</Button>
      <Button variant="primary" disabledReason="編集した項目がありません">保存</Button>
      <IconButton label="表示する列を選ぶ" keys="mod+l"><Settings2 aria-hidden /></IconButton>
    </>
  )
}

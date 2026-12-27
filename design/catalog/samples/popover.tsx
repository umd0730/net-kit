import { useState } from "react"
import { Button } from "@ui/button"
import { CheckList } from "@ui/choice"
import { Popover } from "@ui/popover"

const columns = [{ value: "model", label: "型式" }, { value: "supplier", label: "手配先" }, { value: "due", label: "納期" }]

export default function PopoverSample() {
  const [shown, setShown] = useState(["model", "due"])
  return (
    <Popover trigger={<Button>表示する列</Button>}>
      <div className="w-field-lg"><CheckList all label="表示する列" value={shown} onChange={setShown} options={columns} /></div>
    </Popover>
  )
}

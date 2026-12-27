import { useState } from "react"
import { BulkBar } from "@ui/bulk-bar"
import { Button } from "@ui/button"
import { CheckList } from "@ui/choice"

const drawings = ["KT-1101 直動ガイド取付板", "KT-1102 モータブラケット", "KT-1103 センサ金具"]

/** 置いた領域の下に重なる。領域には relative を付ける。表の Grid では onSelected とつなぐ */
export default function BulkBarSample() {
  const [picked, setPicked] = useState<string[]>([drawings[0]])
  return (
    <div className="relative w-full">
      <div className="w-pane"><CheckList label="図面" value={picked} onChange={setPicked} options={drawings.map((d) => ({ value: d, label: d }))} /></div>
      <BulkBar count={picked.length} onClear={() => setPicked([])}>
        <Button variant="quiet">印刷</Button>
        <Button variant="quiet">承認を依頼</Button>
      </BulkBar>
    </div>
  )
}

import { Button } from "@ui/button"
import { Grid, type Column } from "@ui/grid"
import { EmptyMessage } from "@ui/message"

interface Part { id: string; name: string; due: string }
const columns: Column<Part>[] = [
  { key: "name", header: "品名", width: 240, main: true, value: (r) => r.name },
  { key: "due", header: "納期", width: 120, type: "date", value: (r) => r.due },
]
const empty = <EmptyMessage action={<Button>絞り込みを解除</Button>}>条件に合う部品がありません</EmptyMessage>
const common = { columns, empty, rows: [], rowKey: (r: Part) => r.id, rowName: (r: Part) => r.name }

export default function GridStatesSample() {
  return (
    <div className="grid w-full grid-cols-12 gap-6">
      <div className="col-span-12 flex md:col-span-4"><Grid {...common} id="sample-loading" label="部品 読み込み中" loading /></div>
      <div className="col-span-12 flex md:col-span-4">
        <Grid {...common} id="sample-error" label="部品 読み込みの失敗" error={{ message: "読み込みに失敗しました", onRetry: () => {} }} />
      </div>
      <div className="col-span-12 flex md:col-span-4"><Grid {...common} id="sample-empty" label="部品 該当なし" /></div>
    </div>
  )
}

import { Button } from "@ui/button"
import { EmptyMessage, ErrorMessage, LoadingMessage } from "@ui/message"

const area = "col-span-12 border-y border-border md:col-span-4"

export default function MessageSample() {
  return (
    <div className="grid w-full grid-cols-12 gap-6">
      <div className={area}><LoadingMessage /></div>
      <div className={area}><ErrorMessage onRetry={() => {}}>読み込みに失敗しました</ErrorMessage></div>
      <div className={area}><EmptyMessage action={<Button>絞り込みを解除</Button>}>条件に合う部品がありません</EmptyMessage></div>
    </div>
  )
}

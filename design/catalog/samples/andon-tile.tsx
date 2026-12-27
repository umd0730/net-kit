import { AndonTile } from "@ui/andon/andon"

/** 文字と余白は外枠の大きさから決まる。縮めても、大画面と同じ比率になる */
export default function AndonTileSample() {
  return (
    <div className="@container-size aspect-16/9 w-full bg-andon-base font-bold">
      <div className="grid h-full grid-cols-4 grid-rows-2 gap-2">
        <AndonTile kind="run" name="プレス1" word="運転" />
        <AndonTile kind="stop" name="プレス2" word="停止" minutes={3} waiting />
        <AndonTile kind="stop" name="プレス3" word="停止" minutes={14} waiting overdue />
        <AndonTile kind="stop" name="プレス4" word="対応中" minutes={128} />
        <AndonTile kind="call" name="脱脂" word="呼出" minutes={2} />
        <AndonTile kind="setup" name="化成" word="段取り" minutes={22} />
        <AndonTile kind="off" name="乾燥炉1" word="計画外" />
        <AndonTile kind="lost" name="コンプC" word="通信断" minutes={4} />
      </div>
    </div>
  )
}

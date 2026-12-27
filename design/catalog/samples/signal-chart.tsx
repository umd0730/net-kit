import { SIGNAL_HEIGHT, SignalChart } from "@ui/chart/signal"
import { useWidth } from "@ui/lib/hooks"

const LABELS = 88 // 上限と下限の値を書く、右側の幅
/** 値がない時間は null を返す。線が切れて、欠測とわかる */
const temperature = (t: number) => (t > 40 && t < 48 ? null : 160 + 6 * Math.sin(t / 9) + 2 * Math.sin(t * 2))

export default function SignalChartSample() {
  const [ref, width] = useWidth<HTMLDivElement>()
  return (
    <div ref={ref} style={{ minHeight: SIGNAL_HEIGHT }} className="w-full">
      {width > 0 && <SignalChart name="炉内温度" from={0} to={100} width={width - LABELS} labels={LABELS} sample={temperature} low={155} high={166} />}
    </div>
  )
}

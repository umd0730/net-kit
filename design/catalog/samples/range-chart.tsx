import { useState } from "react"
import { RangeChart, type Range } from "@ui/chart/range-chart"

const sales = [82, 91, 74, 96, 88, null].map((actual, i) => ({ label: `${i + 4}月`, actual, target: 86 }))

export default function RangeChartSample() {
  const [range, setRange] = useState<Range>([3, 4])
  return (
    <div className="w-full">
      <RangeChart label="売上の月別推移" targetName="予算" data={sales} range={range} onRange={setRange} onHover={() => {}} />
    </div>
  )
}

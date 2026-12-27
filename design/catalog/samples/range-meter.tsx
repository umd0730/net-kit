import { RangeMeter } from "@ui/chart/range-meter"

const tags = [
  { name: "炉内温度 中央", value: 166.9, low: 155, high: 168, unit: "℃" },
  { name: "排気ファン電流", value: 16.8, low: null, high: 16, unit: "A" },
  { name: "洗浄液濃度", value: 3.1, low: 2.5, high: 4, unit: "%" },
]

export default function RangeMeterSample() {
  return (
    <ul className="w-dialog max-w-full">
      {tags.map((t) => (
        <li key={t.name} className="flex h-row items-center gap-4 border-b border-border">
          <span className="w-field-sm shrink-0">{t.name}</span>
          <RangeMeter label={t.name} value={t.value} low={t.low} high={t.high} unit={t.unit} />
          <span className="w-field-sm shrink-0 text-right">{t.value} <span className="text-text-muted">{t.unit}</span></span>
        </li>
      ))}
    </ul>
  )
}

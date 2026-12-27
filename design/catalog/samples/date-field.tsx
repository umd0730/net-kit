import { useState } from "react"
import { DateField, PeriodPicker, type Period } from "@ui/date-field"
import { formatDate } from "@ui/lib/format"
import { fromDay, toDay } from "@ui/lib/scale"

const today = formatDate(new Date())

export default function DateFieldSample() {
  const [due, setDue] = useState<string | null>("2027/03/05")
  const [period, setPeriod] = useState<Period>([fromDay(toDay(today) - 9), today])
  return (
    <>
      {/* mark は、カレンダーの中で比べる日 */}
      <div className="w-field-md"><DateField aria-label="納期" value={due} onChange={setDue} mark="2027/02/15" /></div>
      <PeriodPicker label="集計する期間" value={period} onChange={setPeriod} />
    </>
  )
}

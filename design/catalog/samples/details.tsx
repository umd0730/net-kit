import { Details } from "@ui/details"

export default function DetailsSample() {
  return (
    <div className="w-dialog max-w-full">
      <Details items={[
        { name: "図番", value: "KT-1101", copy: "KT-1101" },
        { name: "型式", value: "LGX25-2R-640", copy: "LGX25-2R-640" },
        { name: "手配先", value: "東和機工" },
        { name: "納期", value: "2027/01/22" },
        { name: "備考", value: "取付面の平面度を受入時に確認する。前回の納入分で0.08mmの反りがあった。" },
      ]} />
    </div>
  )
}

import { Copy, FileSpreadsheet, FileText } from "lucide-react"
import { useState } from "react"
import { Button } from "@ui/button"
import { Menu } from "@ui/popover"
import { SplitButton } from "@ui/split-button"
import { useToast } from "@ui/toast"

const suppliers = ["東和機工", "北斗電機", "三葉制御"]

export default function MenuSample() {
  const toast = useToast()
  const [supplier, setSupplier] = useState("東和機工")
  return (
    <>
      <SplitButton
        label="出力の形式を選ぶ" onClick={() => toast("Excelに出力しました")}
        items={[
          { label: "CSVに出力", icon: <FileText />, onSelect: () => toast("CSVに出力しました") },
          { label: "表をコピー", icon: <Copy />, keys: "mod+c", onSelect: () => toast("表をコピーしました") },
        ]}
      ><FileSpreadsheet aria-hidden />Excelに出力</SplitButton>
      <Menu
        trigger={<Button>手配先 {supplier}</Button>}
        items={[
          ...suppliers.map((name) => ({ label: name, checked: name === supplier, onSelect: () => setSupplier(name) })),
          null, // 区切り線
          { label: "手配先を外す", danger: true, onSelect: () => setSupplier("未定") },
        ]}
      />
    </>
  )
}

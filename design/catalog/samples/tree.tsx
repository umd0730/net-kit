import { useState } from "react"
import { Tree, type TreeNode } from "@ui/tree"

const structure: TreeNode[] = [
  { id: "kt", label: "ドアパネル自動搬送・圧入ライン", note: "1式", children: [
    { id: "kt1", label: "ワーク搬入ユニット", note: "1", children: [
      { id: "kt11", label: "直動ガイド", note: "2" },
      { id: "kt12", label: "ギヤードモータ 0.4kW 減速比1/20", note: "1" },
      { id: "kt13", label: "ワーク有無検出用 光電センサ（反射形・耐油ケーブル5m付き）", note: "4" },
    ] },
    { id: "kt2", label: "圧入ユニット", note: "1", children: [
      { id: "kt21", label: "サーボプレス 20kN", note: "1" },
      { id: "kt22", label: "ロードセル", note: "1" },
    ] },
    { id: "kt3", label: "安全・制御", note: "1", children: [{ id: "kt31", label: "シーケンサ CPUユニット", note: "1" }] },
  ] },
]

export default function TreeSample() {
  const [node, setNode] = useState<string | null>("kt11")
  return <div className="w-dialog max-w-full"><Tree label="設備の構成" nodes={structure} value={node} onChange={setNode} initialOpen={["kt", "kt1"]} /></div>
}

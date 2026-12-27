import "@ui/styles"
import { Activity, BellRing, ChartColumn, Cpu, Cylinder, Factory, LayoutGrid, ListTree, Package, Ruler, Table2, Target, TrendingUp } from "lucide-react"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { Root } from "@ui/layout/root"
import { Shell, type AppDef } from "@ui/layout/shell"
import { catalog } from "../design/catalog/app"
import { CylinderPage } from "./apps/design/cylinder-page"
import { PartsPage } from "./apps/design/parts-page"
import { DesignProvider, useDesign } from "./apps/design/store"
import { projects } from "./apps/exec/data"
import { ProjectsPage } from "./apps/exec/projects-page"
import { ResultsPage } from "./apps/exec/results-page"
import { PlcAndonPage } from "./apps/plc/andon-page"
import { PlcCallPage } from "./apps/plc/call-page"
import { initialMachines } from "./apps/plc/data"
import { PlcProgressPage } from "./apps/plc/progress-page"
import { PlcStatusPage } from "./apps/plc/status-page"
import { PlcTagsPage } from "./apps/plc/tags-page"

const apps: AppDef[] = [
  { id: "plc", name: "PLCデータ取得", icon: <Cpu aria-hidden />, pages: [
    { id: "plc-status", name: "稼働状況", icon: <Activity aria-hidden />, component: PlcStatusPage },
    { id: "plc-tags", name: "取得項目", icon: <ListTree aria-hidden />, component: PlcTagsPage },
    { id: "plc-andon", name: "設備アンドン", icon: <LayoutGrid aria-hidden />, component: PlcAndonPage, field: true },
    { id: "plc-progress", name: "生産進捗", icon: <Target aria-hidden />, component: PlcProgressPage, field: true },
    { id: "plc-call", name: "呼び出し", icon: <BellRing aria-hidden />, component: PlcCallPage, field: true },
  ] },
  { id: "design", name: "設備設計支援", icon: <Ruler aria-hidden />, pages: [
    { id: "design-cylinder", name: "シリンダ選定", icon: <Cylinder aria-hidden />, component: CylinderPage },
    { id: "design-parts", name: "部品表", icon: <Package aria-hidden />, component: PartsPage },
  ] },
  { id: "exec", name: "経営ダッシュボード", icon: <TrendingUp aria-hidden />, pages: [
    { id: "exec-results", name: "業績", icon: <ChartColumn aria-hidden />, component: ResultsPage },
    { id: "exec-projects", name: "案件別採算", icon: <Table2 aria-hidden />, component: ProjectsPage },
  ] },
  catalog,
]

function App() {
  const { parts } = useDesign()
  const records = [
    ...initialMachines.map((m) => ({ hash: `plc-status.${m.id}`, name: m.name, kind: "設備", icon: <Factory aria-hidden />, keywords: `${m.short} ${m.address}` })),
    ...projects.map((p) => ({ hash: `exec-projects.${p.id}`, name: p.name, kind: "案件", icon: <TrendingUp aria-hidden />, keywords: `${p.id} ${p.customer} ${p.owner}` })),
    ...parts.map((p) => ({ hash: `design-parts.${p.drawing}`, name: `${p.name} ${p.drawing}`, kind: "部品", icon: <Package aria-hidden />, keywords: `${p.model} ${p.supplier}` })),
  ]
  return <Shell apps={apps} records={records} />
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root><DesignProvider><App /></DesignProvider></Root>
  </StrictMode>,
)

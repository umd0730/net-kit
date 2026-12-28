import "@ui/styles"
import { Activity, BookOpen, Cable, Copy, Fingerprint, MessagesSquare, Radar, ScanSearch, Send, SlidersHorizontal, Unplug } from "lucide-react"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { Root } from "@ui/layout/root"
import { ErrorMessage } from "@ui/message"
import { Frame, type Screen } from "./frame"
import { call, failure, type Ledger } from "./lib/api"
import { AppProvider } from "./lib/store"
import { ArpScreen, DuplicateScreen } from "./screens/arp"
import { CaptureScreen } from "./screens/capture"
import { CommScreen } from "./screens/comm"
import { IpScreen } from "./screens/ip"
import { LedgerScreen } from "./screens/ledger"
import { MacScreen } from "./screens/mac"
import { MonitorScreen } from "./screens/monitor"
import { NicScreen } from "./screens/nic"
import { PingScreen } from "./screens/ping"
import { PortsScreen } from "./screens/ports"

// 検査と審査は、ここに並べた画面を開く。1画面を1行で書く
const screens: Screen[] = [
  { id: "ledger", name: "管理台帳", component: LedgerScreen, group: "台帳", icon: <BookOpen aria-hidden /> },
  { id: "monitor", name: "常時監視", component: MonitorScreen, group: "台帳", icon: <Activity aria-hidden /> },
  { id: "ping", name: "Ping", component: PingScreen, group: "調査", icon: <Send aria-hidden /> },
  { id: "arp", name: "ARP探索", component: ArpScreen, group: "調査", icon: <Radar aria-hidden /> },
  { id: "duplicate", name: "IP重複調査", component: DuplicateScreen, group: "調査", icon: <Copy aria-hidden /> },
  { id: "ports", name: "ポート確認", component: PortsScreen, group: "調査", icon: <Unplug aria-hidden /> },
  { id: "capture", name: "パケットキャプチャ", component: CaptureScreen, group: "調査", icon: <ScanSearch aria-hidden /> },
  { id: "comm", name: "通信テスト", component: CommScreen, group: "調査", icon: <MessagesSquare aria-hidden /> },
  { id: "mac", name: "MACアドレス検索", component: MacScreen, group: "調査", icon: <Fingerprint aria-hidden /> },
  { id: "ip", name: "IP設定", component: IpScreen, group: "このPC", icon: <SlidersHorizontal aria-hidden /> },
  { id: "nic", name: "ネットワーク情報", component: NicScreen, group: "このPC", icon: <Cable aria-hidden /> },
]

const root = createRoot(document.getElementById("root")!)
// 台帳を読み込んでから始める。読めないまま始めると、空の台帳で上書きする恐れがある
const start = () => call<Ledger>("ledger_load").then(
  (first) => root.render(<StrictMode><Root><AppProvider first={first}><Frame screens={screens} /></AppProvider></Root></StrictMode>),
  (e) => root.render(<ErrorMessage onRetry={() => void start()}>台帳の読み込みに失敗しました。{failure(e).message}</ErrorMessage>),
)
void start()

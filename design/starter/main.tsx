import "@ui/styles"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { Root } from "@ui/layout/root"
import { useRoute } from "@ui/lib/hooks"
import { Home } from "./home"

// 検査と審査は、ここに並べた画面を開く。1画面を1行で書く
const screens = [
  { id: "home", name: "最初の画面", component: Home },
]

function App() {
  const [id] = useRoute()
  const { component: Screen } = screens.find((s) => s.id === id) ?? screens[0]
  return <Screen />
}

createRoot(document.getElementById("root")!).render(<StrictMode><Root><App /></Root></StrictMode>)

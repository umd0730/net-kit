import "@ui/styles"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { Root } from "@ui/layout/root"
import { Shell } from "@ui/layout/shell"
import { catalog } from "./app"

createRoot(document.getElementById("root")!).render(<StrictMode><Root><Shell apps={[catalog]} records={[]} /></Root></StrictMode>)

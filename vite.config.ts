import { fileURLToPath } from "node:url"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@ui": fileURLToPath(new URL("./design/ui", import.meta.url)), "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  // light-dark() をそのまま出力するため、対応ブラウザを下限にする
  build: { target: ["chrome123", "edge123", "firefox120", "safari17.5"], cssTarget: ["chrome123", "edge123", "firefox120", "safari17.5"] },
})

// デザインシステムから新しいアプリを始める。部品、見本、文書、検査を写し、参考例のアプリは入れない。
// 使い方: npm run new -- ../在庫管理/frontend
import { execFileSync, execSync } from "node:child_process"
import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../..", import.meta.url))
const target = process.argv[2] && resolve(process.env.INIT_CWD ?? ".", process.argv[2])
if (!target) { console.error("作る場所を指定してください。例: npm run new -- ../在庫管理/frontend"); process.exit(1) }
if (existsSync(target) && readdirSync(target).length) { console.error(`空のフォルダではありません: ${target}`); process.exit(1) }

const copy = (from, to = from) => cpSync(join(root, from), join(target, to), { recursive: true, filter: (f) => !/(?:settings\.local\.json|new-app\.mjs)$/.test(f) })
// 一番上には、ツールがそこに置くことを求めるものだけを置く。文書、検査、審査の記録は design にまとめる
const shared = [
  ".claude", ".codex", ".agents", ".github/workflows/check.yml", ".gitattributes", ".gitignore", "CLAUDE.md",
  "components.json", "index.html", "package.json", "package-lock.json", "tsconfig.json", "vite.config.ts",
  "design/ui", "design/catalog",
  "design/DESIGN.md", "design/COMPONENT_SPEC.md", "design/ANDON_SPEC.md", "design/AUDIT_CHECKLIST.md", "design/REVIEW.md", "design/githooks", "design/scripts",
]
for (const f of shared) copy(f)
copy("design/starter/main.tsx", "src/main.tsx")
copy("design/starter/home.tsx", "src/home.tsx")
copy("design/starter/review.config.mjs", "design/review.config.mjs")
for (const f of ["AGENTS.md", "README.md"]) copy(`design/starter/${f}`, f)

const edit = (f, change) => writeFileSync(join(target, f), change(readFileSync(join(target, f), "utf8")))
// 画面の題名は、まずフォルダの名前にしておく
edit("index.html", (s) => s.replace(/<title>.*<\/title>/, `<title>${basename(target).replace(/[&<>]/g, "")}</title>`))
edit("src/home.tsx", (s) => s.replace("アプリ名", basename(target).replace(/[&<>{}]/g, "")))

let revision = "不明"
try { revision = execSync("git rev-parse --short HEAD", { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString().trim() } catch { /* 履歴がなくても作れる */ }
// npm の名前に使えない文字は - にする
const name = basename(target).toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[-._]+|-+$/g, "") || "app"
edit("package.json", (s) => {
  const p = JSON.parse(s)
  delete p.scripts.new
  // 後で部品の改良を取り込むとき、どの時点から分かれたかを調べるための記録
  return `${JSON.stringify({ ...p, name, businessUi: revision }, null, 2)}\n`
})
edit("package-lock.json", (s) => { const p = JSON.parse(s); p.name = p.packages[""].name = name; return `${JSON.stringify(p, null, 2)}\n` })
// 最初の画面は空なので、審査するものがない。書き換えると記録が古くなり、審査が要る
execFileSync(process.execPath, [join(target, "design/scripts/review.mjs"), "accept", "home", "まだ何も作っていない空の画面"], { stdio: "ignore" })
console.log(`作りました: ${target}\n次に実行: cd "${target}" && npm install && npm run dev`)

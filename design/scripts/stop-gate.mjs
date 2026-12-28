// AIが作業を終えようとしたときに動く。画面のコードが変わっていれば npm run verify を実行し、不適合なら差し戻す
// Claude Code、Codex、Antigravity が同じものを呼ぶ。違うのは、差し戻しの伝え方だけ
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const LIMIT = 3 // 続けて差し戻す回数。超えたら、残った不適合を添えて人に渡す
const root = fileURLToPath(new URL("../..", import.meta.url)), design = join(root, "design"), tool = process.argv[2]
let input = {}
try { input = JSON.parse(readFileSync(0, "utf8")) } catch { /* 入力がなくても検査はする */ }

const allow = (message) => { console.log(JSON.stringify(tool === "antigravity" ? { decision: "stop", ...(message && { reason: message }) } : message ? { systemMessage: message } : {})); process.exit(0) }
const back = (reason) => { console.log(JSON.stringify({ decision: tool === "antigravity" ? "continue" : "block", reason })); process.exit(0) }

if (!existsSync(join(root, "node_modules"))) allow()
spawnSync(process.execPath, [join(design, "scripts/setup-hooks.mjs")], { stdio: "ignore" })
const walk = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)])) : [])
const files = [...walk(join(root, "src")), ...walk(join(root, "src-gpui/src")), join(root, "src-gpui/build.rs"), ...walk(join(design, "ui")), ...walk(join(design, "review")), join(design, "review.config.mjs"), join(root, "index.html")].filter(existsSync).sort()
const hash = createHash("sha256").update(files.map((f) => f + readFileSync(f, "utf8")).join("\n")).digest("hex")
const memo = join(design, ".review/gate.json")
const last = existsSync(memo) ? JSON.parse(readFileSync(memo, "utf8")) : {}
const remember = (v) => { mkdirSync(join(design, ".review"), { recursive: true }); writeFileSync(memo, JSON.stringify({ hash, ...v })) }
const again = !!(input.stop_hook_active ?? input.continuationActive)

// 画面に触れていない作業や、前に伝えたままの状態で質問に答えただけのときは、止めない
if (last.hash === hash && (last.ok || !again)) allow()
if (!last.hash) try { if (!execFileSync("git", ["status", "--porcelain", "--", "src", "src-gpui/src", "src-gpui/build.rs", "design/ui", "design/review", "design/review.config.mjs", "index.html"], { cwd: root, encoding: "utf8" }).trim()) { remember({ ok: true }); allow() } } catch { /* git がなければ検査する */ }

const run = (script) => spawnSync("npm", ["run", "--silent", script], { cwd: root, encoding: "utf8", shell: process.platform === "win32", maxBuffer: 1 << 26 })
let result = run("check")
if (!result.status) result = run("review:check")
if (!result.status) { remember({ ok: true }); allow() }
const lines = `${result.stdout}${result.stderr}`.split("\n").filter((l) => /^NG|^\s{6}|error|npm run review|利用者に/i.test(l)).slice(0, 30).join("\n")
if (result.status === 3) { remember({ ok: false, count: 0 }); allow(`画面の審査で、人の判断が要る不適合が残っています。\n${lines}`) }
const count = again ? (last.count ?? 0) + 1 : 1
remember({ ok: false, count })
if (count > LIMIT) allow(`画面の検査が${LIMIT}回続けて不適合でした。残りを確認してください。\n${lines}`)
back(`画面の検査か審査が終わっていない（${count}/${LIMIT}回目）。次を直し、npm run verify が通ってから終える。\n${lines || `npm run check の出力を確認する\n${result.stderr.slice(-800)}`}`)

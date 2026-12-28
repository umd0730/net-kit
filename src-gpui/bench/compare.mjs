// Linux 上の描画時間。ベースラインは main のリリース相当のバンドルを使う。
import { execFileSync, spawn } from "node:child_process"
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { dirname, extname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { once } from "node:events"

const here = dirname(fileURLToPath(import.meta.url))
const project = resolve(here, "../..")
const baseline = resolve(process.env.NETKIT_MAIN ?? project)
const binary = resolve(process.env.NETKIT_GPUI ?? join(project, "src-gpui/target/release/net-kit-gpui"))
const output = resolve(process.argv[2] ?? "benchmark.json")
const repeat = Number(process.env.NETKIT_REPEATS ?? 7)
const chromium = process.env.BROWSER_PATH ?? "/usr/bin/chromium"
const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: baseline, encoding: "utf8" }).trim()
if (!process.env.DISPLAY) throw new Error("計測用の X11 ディスプレイを DISPLAY に指定してください")
if (!Number.isInteger(repeat) || repeat < 0) throw new Error("NETKIT_REPEATS に回数を指定してください")
execFileSync("git", ["diff", "--quiet", "HEAD", "--", "src", "design", "index.html", "package.json", "package-lock.json", "vite.config.ts"], { cwd: baseline })
const temp = mkdtempSync(join(dirname(output), "net-kit-bench-"))
const port = Number(process.env.NETKIT_BENCH_PORT ?? 0)
const WAIT_MS = 60_000
const runs = new Map()
const type = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" }

function timedRun(command, args, label, measure, extraEnv = {}) {
  const start = Date.now()
  const child = spawn(command, args, {
    env: { ...process.env, ...extraEnv }, detached: true, stdio: ["ignore", "pipe", "pipe"],
  })
  let stderr = ""
  child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-6000) })
  const exit = new Promise((_, reject) => {
    child.on("error", reject)
    child.on("exit", (code) => reject(new Error(`${label} が終了しました (${code})\n${stderr}`)))
  })
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} が応答しません\n${stderr}`)), WAIT_MS)
  })
  return Promise.race([measure(child), exit, timeout]).then(({ ready, switches }) => {
    if (!Number.isFinite(ready) || ready < start
        || switches?.length !== 20 || switches.some((x) => !Number.isFinite(x) || x < 0)) {
      throw new Error(`${label} の計測値を読み取れません`)
    }
    return { startupMs: ready - start, switchMs: switches }
  }).finally(async () => {
    clearTimeout(timer)
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      const ended = once(child, "exit")
      try { process.kill(-child.pid, "SIGTERM") } catch (error) { if (error.code !== "ESRCH") throw error }
      await ended
    }
  })
}

async function main() {
  const { build } = await import(pathToFileURL(join(baseline, "node_modules/vite/dist/node/index.js")).href)
  const dist = join(temp, "main")
  const demo = (id) => id.split("?", 1)[0].endsWith("/src/lib/demo.ts")
  const noDemoDelay = {
    name: "benchmark-fixture",
    enforce: "pre",
    transform(code, id, options) {
      if (demo(id)) {
        const fixture = code.replace("  await wait(20)\n", "")
        return options?.ssr
          ? fixture.replace(/^setInterval\(.+\)$/m, "$&.unref()")
          : fixture
      }
      if (id.split("?", 1)[0].endsWith("/src/lib/api.ts")) return code.replace("import.meta.env.DEV && !inApp", "!inApp")
    },
  }
  await build({
    root: baseline,
    logLevel: "error",
    plugins: [noDemoDelay],
    build: { outDir: dist },
  })
  const fixtureBuild = await build({
    root: baseline,
    logLevel: "error",
    plugins: [noDemoDelay],
    build: { write: false, ssr: resolve(baseline, "src/lib/demo.ts"), minify: false },
  })
  if (Array.isArray(fixtureBuild) || !("output" in fixtureBuild)) throw new Error("台帳の見本をビルドできません")
  const fixtureModule = join(temp, "fixture.mjs")
  writeFileSync(fixtureModule, fixtureBuild.output.find(({ type }) => type === "chunk").code)
  const data = await import(pathToFileURL(fixtureModule).href)
  const fixture = join(temp, "ledger.json")
  const ledger = await data.call("ledger_load", {})
  writeFileSync(fixture, JSON.stringify(ledger))

  const index = readFileSync(join(dist, "index.html"), "utf8")
    .replace("</body>", '<script type="module" src="./probe.js"></script></body>')
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost")
    if (req.method === "POST" && url.pathname.startsWith("/measure/")) {
      const run = runs.get(url.searchParams.get("run"))
      let data = ""
      for await (const chunk of req) data += chunk
      if (run) {
        if (url.pathname === "/measure/ready") run.ready = JSON.parse(data)
        if (url.pathname === "/measure/switch") run.finish({ ready: run.ready, switches: JSON.parse(data) })
      }
      return res.writeHead(204).end()
    }
    if (url.pathname === "/") return res.writeHead(200, { "Content-Type": type[".html"] }).end(index)
    if (url.pathname === "/probe.js") return res.writeHead(200, { "Content-Type": type[".js"] }).end(readFileSync(join(here, "probe.js")))
    const path = resolve(dist, "." + url.pathname)
    if (!path.startsWith(dist + "/") || !existsSync(path) || !statSync(path).isFile()) return res.writeHead(404).end()
    res.writeHead(200, { "Content-Type": type[extname(path)] ?? "application/octet-stream" })
    createReadStream(path).pipe(res)
  })
  server.listen(port, "127.0.0.1")
  await once(server, "listening")
  const url = `http://127.0.0.1:${server.address().port}`
  const result = { revision, fixtureDevices: ledger.devices.length, windowSize: [1280, 800], iterations: repeat, main: [], gpui: [] }
  try {
    for (let n = 0; n <= repeat; n++) {
      const runMain = () => timedRun(chromium, [
        "--ozone-platform=x11", "--no-sandbox", "--no-first-run", "--disable-background-networking",
        "--disable-dev-shm-usage", "--disable-gpu", "--window-size=1280,800", "--force-device-scale-factor=1",
        `--user-data-dir=${join(temp, `chrome-${n}`)}`, `--app=${url}/?run=${n}`,
      ], "main", () => new Promise((finish) => runs.set(String(n), { finish })))
      const runGpui = () => timedRun(binary, ["--benchmark-fixture", fixture], "GPUI", (child) => {
        return new Promise((finish) => {
          let output = ""
          child.stdout.on("data", (chunk) => {
            output += chunk
            const ready = output.match(/^NETKIT_READY (.+)$/m)
            const switches = output.match(/^NETKIT_SWITCH (\[[^\n]+\])$/m)
            if (ready && switches) {
              const screens = [...output.matchAll(/^NETKIT_SCREEN (.+)$/gm)].map((match) => match[1])
              if (n === 0 && screens.length !== 11) return
              if (n === 0) console.log(`GPUI 起動確認: ${screens.join("、")}`)
              finish({ ready: Number(ready[1]), switches: JSON.parse(switches[1]) })
            }
          })
        })
      }, n === 0 ? { NETKIT_SMOKE_SCREENS: "1" } : {})
      // 最初の一組は準備運転。以降は順番を交互にし、並行して走らせない。
      let a, b
      if (n % 2 === 0) { a = await runMain(); b = await runGpui() }
      else { b = await runGpui(); a = await runMain() }
      if (n) { result.main.push(a); result.gpui.push(b) }
      console.log(`${n}/${repeat}  main=${a.startupMs.toFixed(1)} ms  GPUI=${b.startupMs.toFixed(1)} ms`)
    }
    writeFileSync(output, JSON.stringify(result, null, 2) + "\n")
  } finally {
    server.close()
  }
}

try {
  await main()
  process.exitCode = 0
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  rmSync(temp, { recursive: true, force: true })
}

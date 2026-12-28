// 画面の一覧と撮影。画面の一覧は src/app.rs から、撮る場面は src/review.rs から読む
// 撮影には Linux、Rust、Xvfb、ImageMagick、Vulkan（画面のない環境では Mesa の lavapipe）が要る。記録の確認には要らない
import { execFileSync, spawn } from "node:child_process"
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"

export const root = fileURLToPath(new URL("../..", import.meta.url)), design = join(root, "design")
const source = join(root, "src")
/** 画面の本体があるファイル。画面を足したら書き足す */
const FILES = {
  ledger: "device.rs", mac: "device.rs",
  monitor: "network.rs", ping: "network.rs", arp: "network.rs", duplicate: "network.rs", ports: "network.rs", ip: "network.rs", nic: "network.rs",
  capture: "tools.rs", comm: "tools.rs",
}

/** 画面ごとの id、名前、画面のファイル、ほかのファイル */
export function screens() {
  const text = readFileSync(join(source, "app.rs"), "utf8")
  const names = (fn) => new Map([...(text.match(new RegExp(`fn ${fn}\\(self\\)[\\s\\S]*?\\n    }`))?.[0] ?? "").matchAll(/Self::(\w+) => "([^"]+)"/g)].map(([, page, value]) => [page, value]))
  const ids = names("id"), titles = names("title")
  if (!ids.size) throw new Error("src/app.rs から画面の一覧を読めない")
  const files = readdirSync(source).filter((f) => f.endsWith(".rs")).map((f) => join(source, f))
  return [...ids].map(([page, id]) => {
    if (!FILES[id]) throw new Error(`画面 ${id}（${page}）のファイルを、design/scripts/screens.mjs の FILES に書く`)
    const own = join(source, FILES[id])
    return { id, name: titles.get(page), own: [own], shared: [...files.filter((f) => f !== own), join(root, "build.rs"), join(design, "tokens.css")] }
  })
}

/** 見本のデータを入れた画面を順に出し、1場面ずつ画像にする。take(画面のid, 場面の名前, 保存先を受け取って撮る関数) */
export async function capture(ids, take) {
  const args = ["build", "--locked", "--features", "review", "--manifest-path", join(root, "Cargo.toml")]
  execFileSync("cargo", args, { stdio: ["ignore", "ignore", "inherit"] })
  const target = JSON.parse(execFileSync("cargo", ["metadata", "--no-deps", "--format-version", "1", "--manifest-path", join(root, "Cargo.toml")], { encoding: "utf8" })).target_directory
  const home = mkdtempSync(join(tmpdir(), "net-kit-review-"))
  const server = spawn("Xvfb", ["-displayfd", "3", "-screen", "0", "1600x1800x24", "-nolisten", "tcp"], { stdio: ["ignore", "ignore", "ignore", "pipe"] })
  let app
  try {
    const display = await new Promise((resolve, reject) => {
      server.on("error", reject)
      server.on("exit", () => reject(new Error("Xvfb を起動できない")))
      server.stdio[3].once("data", (text) => resolve(`:${String(text).trim()}`))
    })
    const env = { ...process.env, DISPLAY: display, TZ: "Asia/Tokyo", XDG_DATA_HOME: home, NETKIT_REVIEW_SCREENS: ids.join(",") }
    delete env.WAYLAND_DISPLAY
    app = spawn(join(target, "debug/net-kit"), ["--review"], { env, stdio: ["pipe", "pipe", "inherit"] })
    const failed = new Promise((_, reject) => app.on("error", reject)), limit = setTimeout(() => app.kill(), 60_000 + ids.length * 30_000)
    const walk = (async () => {
      for await (const line of createInterface({ input: app.stdout })) {
        const scene = line.match(/^NETKIT_SCENE (\S+) (.+) (\d+)$/)
        if (!scene) continue
        const [, id, name, width] = scene
        take(id, name, (path) => execFileSync("import", ["-window", "Net-Kit", "-strip", path], { env }))
        app.stdin.write("\n")
      }
    })()
    await Promise.race([walk, failed])
    clearTimeout(limit)
  } finally {
    app?.kill()
    server.kill()
    rmSync(home, { recursive: true, force: true })
  }
}

// 実際の画面をブラウザで開き、AIが作ったように見える作りを探す。押す操作は、design/review.config.mjs に書いた「開いた状態」だけ
// 使い方: npm run audit:slop            すべての画面
//         npm run audit:slop -- orders   画面を選ぶ
//         npm run audit:slop -- --self-test   検査そのものが働くかを確かめる
// 意図した表現は、要素に data-ui-original="理由" を付けると適合になる
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { config, design, detect, launch, options, root, screens, serve } from "./browser.mjs"

/** 位置を持つ要素の場所。マウスを重ねる前後で比べる */
const places = () => [...document.querySelectorAll(document.querySelector("main") ? "main *, aside *" : "body *")].filter((e) => !(e instanceof SVGElement) && !["absolute", "fixed"].includes(getComputedStyle(e).position)).map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round).join() })

const browser = await launch()
let failures = 0

if (process.argv.includes("--self-test")) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const read = (f) => readFileSync(join(design, "scripts", f), "utf8")
  await page.setContent(read("slop-bad.html"))
  const hit = new Set((await page.evaluate(detect, options)).found.map((f) => f.rule))
  const rules = ["左の色線", "光とグラデーション", "緑の点", "同じことの説明", "見出しの上の小ラベル", "スクロールバー", "行の押せる範囲", "ボタンの文言", "文言", "絵文字", "記号", "数字", "バッジ", "重なった面", "文字の大きさ", "アイコン", "操作の形"]
  for (const r of rules) if (!hit.has(r)) { failures++; console.log(`NG  見つけられない: ${r}`) }
  await page.setContent(read("slop-good.html"))
  const good = await page.evaluate(detect, options)
  for (const f of good.found) { failures++; console.log(`NG  誤って指摘: ${f.rule}  ${f.where}  ${f.message}`) }
  if (good.originals.length !== 1) { failures++; console.log("NG  data-ui-original が働いていない") }
  console.log(failures ? `\n${failures}件の不適合` : `検査の確認: ${rules.length}項目すべてを見つけ、よい例は指摘しない`)
} else {
  const { url, close } = await serve()
  const { states = {} } = await config()
  const picked = process.argv.slice(2).filter((a) => !a.startsWith("-"))
  const pages = picked.length ? picked : screens().map((s) => s.id)
  if (!pages.length) { console.log("NG  src/main.tsx に画面の登録が見つからない"); failures++ }
  const seen = new Map(), originals = new Set(), controls = new Map()
  const report = (id, rule, message, where = "") => { const key = `${id}  ${rule}: ${message}${where && `  ${where}`}`; if (!seen.has(key)) { seen.set(key, 1); failures++; console.log(`NG  ${key}`) } }
  // 初回の読み込みで、開発用の部品の準備を済ませる
  const warm = await browser.newPage(); await warm.goto(url, { waitUntil: "networkidle" }); await warm.close()
  for (const colorScheme of ["light", "dark"]) {
    const queue = [...pages]
    const work = async () => { for (let id = queue.shift(); id; id = queue.shift()) {
      const context = await browser.newContext({ viewport: { width: 1536, height: 864 }, locale: "ja-JP", colorScheme })
      const page = await context.newPage()
      page.on("pageerror", (e) => report(id, "動作の警告", e.message.split("\n")[0].slice(0, 160)))
      page.on("console", (m) => { if (["error", "warning"].includes(m.type())) report(id, "動作の警告", m.text().split("\n")[0].slice(0, 160)) })
      await page.addInitScript(() => { window.__shift = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__shift += e.value }).observe({ type: "layout-shift", buffered: true }) })
      await page.goto(`${url}#${id}`, { waitUntil: "load" })
      await page.waitForTimeout(900)
      const result = await page.evaluate(detect, options)
      for (const f of result.found) report(id, f.rule, f.message, f.where)
      for (const o of result.originals) originals.add(`${id}  ${o}`)
      for (const c of result.controls) { const m = controls.get(c.name) ?? controls.set(c.name, new Map()).get(c.name); m.set(c.role, id) }
      const shift = await page.evaluate(() => window.__shift)
      if (shift > 0.05) report(id, "位置のずれ", `読み込みの途中で内容が動く（ずれの量 ${shift.toFixed(2)}、上限 0.05）`)
      // マウスを重ねても、周りの部品が動かないこと。時刻で値が変わる画面では、もう一度見て確かめる
      if (colorScheme === "light")
        for (const b of (await page.locator(`${await page.locator("main").count() ? "main " : ""}button:visible`).all()).slice(0, 10)) {
          await page.mouse.move(2, 2); await page.waitForTimeout(60)
          const before = await page.evaluate(places)
          await b.hover({ timeout: 500 }).catch(() => {}); await page.waitForTimeout(180)
          const during = await page.evaluate(places)
          if (before.length === during.length && before.some((x, i) => x !== during[i])) {
            await page.mouse.move(2, 2); await page.waitForTimeout(180)
            if ((await page.evaluate(places)).join() === before.join()) report(id, "位置のずれ", "マウスを重ねると、周りの部品が動く", (await b.innerText()).slice(0, 24) || await b.getAttribute("aria-label") || "")
          }
        }
      // 詳細、ダイアログ、メニューを開いた状態。開き方は design/review.config.mjs に書いたものだけを使う
      for (const [name, open] of Object.entries(states[id] ?? {})) {
        await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() }); await page.goto("about:blank"); await page.goto(`${url}#${id}`, { waitUntil: "load" }); await page.waitForTimeout(500)
        try { await open(page) } catch (e) { report(id, "開いた状態", `「${name}」を開けない: ${e.message.split("\n")[0].slice(0, 120)}`); continue }
        await page.waitForTimeout(300)
        const opened = await page.evaluate(detect, options)
        for (const f of opened.found) report(`${id}（${name}）`, f.rule, f.message, f.where)
        for (const o of opened.originals) originals.add(`${id}  ${o}`)
      }
      await context.close()
    } }
    await Promise.all([work(), work(), work(), work()])
  }
  for (const [name, roles] of controls) if (roles.size > 1) report([...roles.values()].join("と"), "操作の形", `「${name}」が画面によって違う部品になっている（${[...roles.keys()].join("、")}）`)
  console.log(`画面: ${pages.length}画面を明暗で検査`)
  if (originals.size) console.log(`意図した表現: ${originals.size}か所\n${[...originals].map((o) => `    ${o}`).join("\n")}`)
  console.log(failures ? `\n${failures}件の不適合` : "\nAIスロップの不適合なし")
  await close()
}
await browser.close()
process.exit(failures ? 1 : 0)

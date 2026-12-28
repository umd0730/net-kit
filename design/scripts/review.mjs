// AIによる画面の審査。画面を撮り、作ったAIとは別のAIが見た結果を記録し、古くなった記録を見つける
//   npm run review            審査が要る画面を撮り、審査の進め方を示す。画面を選ぶときは npm run review -- shots 画面のid
//   npm run review:record     審査役が書いた回答を調べて記録する
//   npm run review:check      すべての画面に、今のコードに対する記録があるかを調べる
//   npm run review:accept -- 画面のid 理由   残った不適合を、人が認める
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { basename, dirname, join, relative } from "node:path"
import { config, design, detect, launch, options, root, screens, serve } from "./browser.mjs"
import { isNative, nativeScreens, shootNative } from "./native.mjs"

const LIMIT = 3 // 直して審査し直す回数。超えたら人が決める
const work = join(design, ".review"), records = join(design, "review")
const read = (p) => readFileSync(p, "utf8").replaceAll("\r\n", "\n")
const json = (p) => (existsSync(p) ? JSON.parse(read(p)) : null)
const save = (p, v) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, `${JSON.stringify(v, null, 2)}\n`) }
const sha = (v) => createHash("sha256").update(v).digest("hex").slice(0, 16)
const rel = (p) => relative(root, p).replaceAll("\\", "/")
const recordOf = (id) => join(records, `${id}.json`)

/** 審査する項目。design/AUDIT_CHECKLIST.md の番号付きの項目を、そのまま使う */
const items = [...read(join(design, "AUDIT_CHECKLIST.md")).matchAll(/^\d+\. \*\*(.+?)\*\* (.+)$/gm)].map(([, name, text]) => ({ name, text }))

/* ---------- 画面とコードの対応 ---------- */
const resolveFile = (from, spec) => {
  const base = spec.startsWith("@ui/") ? join(design, "ui", spec.slice(4)) : spec.startsWith("@/") ? join(root, "src", spec.slice(2)) : spec.startsWith(".") ? join(dirname(from), spec) : null
  return base && ["", ".tsx", ".ts", "/index.ts", "/index.tsx"].map((x) => base + x).find((p) => /\.(?:tsx?|css)$/.test(p) && existsSync(p))
}
const importsOf = (file) => [...read(file).matchAll(/(?:from|import) "([^"]+)"/g)].map((m) => resolveFile(file, m[1])).filter(Boolean)
/** 置き場所、読み込み先、コメントは見た目と動きを変えないので、指紋に入れない */
const plain = (s) => s.replace(/((?:from|import) )"[^"]+"/g, "$1").replace(/(?<![\w"'./])\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1").split("\n").map((l) => l.trimEnd()).filter(Boolean).join("\n")
const reach = (queue) => { const seen = new Set(); while (queue.length) { const f = queue.pop(); if (f && !seen.has(f)) { seen.add(f); queue.push(...importsOf(f)) } } return [...seen] }
const main = join(root, "src/main.tsx"), isApp = (f) => rel(f).startsWith("src/")
/** 画面の部品を読み込んでいるファイル */
const fileOf = (component) => { const m = [...read(main).matchAll(/import (?:(\w+),? ?)?(?:\{([^}]*)\} )?from "([^"]+)"/g)].find((m) => m[1] === component || m[2]?.split(",").some((n) => n.trim().split(" ").at(-1) === component)); return m && resolveFile(main, m[3]) }
const hash = (list) => sha(list.map((f) => `${basename(f)}\n${plain(read(f))}`).sort().join("\n"))
function fingerprint(component) {
  // 登録の行から追えなければ、入口からすべてを数える
  const seen = reach([fileOf(component) ?? main]), all = screens().map((s) => fileOf(s.component))
  // ナビなど、画面の外側で全画面に出るもの。変われば撮り直すが、画面を1つ足しただけでは数えない
  const frame = reach(importsOf(main).filter((f) => isApp(f) && !all.includes(f))).filter((f) => !seen.includes(f))
  const styles = readdirSync(join(design, "ui/styles")).map((f) => join(design, "ui/styles", f))
  const own = seen.filter(isApp), shared = [...new Set([...seen.filter((f) => !isApp(f)), ...styles, ...frame])]
  return { own: hash(own), shared: hash(shared), files: own.sort() }
}
async function targets() {
  const { skip = {}, states = {} } = await config()
  const native = (await nativeScreens()).map((s) => ({ id: s.id, name: s.name, own: hash(s.own), shared: hash(s.shared), files: s.own, states: {} }))
  return [...screens().map((s) => ({ ...s, ...fingerprint(s.component), states: states[s.id] ?? {} })), ...native].filter((s) => !skip[s.id])
}
const current = (t) => { const r = json(recordOf(t.id)); return r && r.own === t.own && r.shared === t.shared ? r : null }
const bad = (r) => r.items.filter((i) => i.verdict === "不適合")

/** 記録の状態を1画面ずつ返す */
function judge(t) {
  // 開く面があるのに、開いた状態を撮っていなければ、中を誰も見ていないことになる
  const layers = t.files.some((f) => /<(?:Dialog|Popover|Inspector)\b/.test(read(f)))
  if (layers && !Object.keys(t.states).length) return { ok: false, why: "開く面（Dialog、Popover、Inspector）があるのに、design/review.config.mjs の states に開き方がない" }
  const r = current(t)
  if (!r) return { ok: false, why: existsSync(recordOf(t.id)) ? "記録の後にコードが変わった" : "まだ審査していない" }
  if (r.accepted) return { ok: true }
  if (bad(r).length) return { ok: false, human: r.round >= LIMIT, why: `不適合が${bad(r).length}件（${r.round}回目）\n${bad(r).map((i) => `      ${i.name}: ${i.note}（${i.evidence}）`).join("\n")}` }
  return { ok: true }
}

/* ---------- 撮影 ---------- */
async function shoot(all) {
  const web = all.filter((t) => !isNative(t.id)), native = all.filter((t) => isNative(t.id))
  return [...(web.length ? await shootWeb(web) : []), ...(native.length ? await shootWindows(native) : [])]
}
/** ネイティブ版は、撮る場面を src-gpui/src/review.rs に書く */
async function shootWindows(list) {
  const images = Object.fromEntries(list.map((t) => [t.id, {}])), dirOf = (id) => join(work, "shots", id)
  for (const t of list) { rmSync(dirOf(t.id), { recursive: true, force: true }); mkdirSync(dirOf(t.id), { recursive: true }) }
  await shootNative(list.map((t) => t.id), (id, name, save) => { const path = join(dirOf(id), `${name}.png`); save(path); images[id][`${name}.png`] = sha(readFileSync(path)) })
  const problems = []
  for (const t of list) {
    const missing = ["明", "暗", "狭い"].filter((name) => !images[t.id][`${name}.png`])
    if (missing.length) problems.push(`${t.id}  撮れなかった場面: ${missing.join("、")}`)
    else save(join(dirOf(t.id), "manifest.json"), { own: t.own, shared: t.shared, images: images[t.id] })
  }
  return problems
}
async function shootWeb(list) {
  const { url, close } = await serve(), browser = await launch(), problems = []
  const warm = await browser.newPage(); await warm.goto(url, { waitUntil: "networkidle" }); await warm.close()
  for (const t of list) {
    const dir = join(work, "shots", t.id), images = {}
    rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true })
    const take = async (name, { colorScheme = "light", width = 1536, open } = {}) => {
      const context = await browser.newContext({ viewport: { width, height: 864 }, locale: "ja-JP", timezoneId: "Asia/Tokyo", colorScheme, reducedMotion: "reduce" })
      const page = await context.newPage()
      // 時刻を止め、同じコードなら同じ画像になるようにする
      await page.clock.setFixedTime(new Date("2027-01-22T10:00:00+09:00"))
      await page.goto(`${url}#${t.id}`, { waitUntil: "load" }); await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(900)
      try { if (open) { await open(page); await page.waitForTimeout(500) } } catch (e) { problems.push(`${t.id}  「${name}」を開けない: ${e.message.split("\n")[0]}`) }
      const image = await page.screenshot({ path: join(dir, `${name}.png`), caret: "hide" })
      images[`${name}.png`] = sha(image)
      if (open) for (const f of (await page.evaluate(detect, options)).found) problems.push(`${t.id}（${name}）  ${f.rule}: ${f.message}  ${f.where}`)
      await context.close()
    }
    await take("明"); await take("暗", { colorScheme: "dark" }); await take("狭い", { width: 960 })
    for (const [name, open] of Object.entries(t.states)) await take(name, { open })
    save(join(dir, "manifest.json"), { own: t.own, shared: t.shared, images })
  }
  await browser.close(); await close()
  return problems
}

const [command = "shots", ...args] = process.argv.slice(2)
if (!["shots", "record", "check", "accept"].includes(command)) { console.log(`NG  知らない命令: ${command}。画面を選んで撮るときは npm run review -- shots 画面のid`); process.exit(1) }
if (!items.length) { console.log("NG  design/AUDIT_CHECKLIST.md に審査の項目が見つからない"); process.exit(1) }

if (command === "shots") {
  const all = await targets(), list = args.length ? all.filter((t) => args.includes(t.id)) : all.filter((t) => !current(t) || (bad(current(t)).length && !current(t).accepted))
  if (!list.length) { console.log("審査が要る画面はない"); process.exit(0) }
  const problems = await shoot(list), rest = []
  for (const t of list) {
    const old = json(recordOf(t.id)), shot = json(join(work, "shots", t.id, "manifest.json"))
    if (!shot) continue
    // 共通の部品だけが変わり、画像が1画素も変わらなければ、前の審査を引き継ぐ
    if (!args.length && old && old.own === t.own && (old.accepted || !bad(old).length) && JSON.stringify(old.images) === JSON.stringify(shot.images)) { save(recordOf(t.id), { ...old, shared: t.shared }); console.log(`引き継ぎ  ${t.id}  見た目が変わっていない`) }
    else rest.push(t)
  }
  for (const p of problems) console.log(`NG  ${p}`)
  if (!rest.length) process.exit(problems.length ? 1 : 0)
  console.log(`
審査が要る画面: ${rest.length}件
${rest.map((t) => `  ${t.id}（${t.name}） 画像 design/.review/shots/${t.id}/  コード ${t.files.map(rel).join(" ")}`).join("\n")}

次にすること
1. 審査役（ui-reviewer）に、上の画面の id を渡す。作った側の説明や意図は渡さない。審査役は design/REVIEW.md に従う
   審査役を呼び出せないときは、新しい会話か別のAIに「design/REVIEW.md に従って審査して」と頼む
2. 審査役が design/.review/answers/<id>.json を書いたら、npm run review:record
3. 不適合があれば直し、npm run review からやり直す。${LIMIT}回で残ったものは、利用者に判断を求める`)
  process.exit(problems.length ? 1 : 0)
}

if (command === "record") {
  const dir = join(work, "answers"), all = await targets()
  const answers = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : []
  if (!answers.length) { console.log("NG  design/.review/answers に回答がない"); process.exit(1) }
  let failures = 0
  for (const f of answers) {
    const id = f.slice(0, -5), t = all.find((x) => x.id === id), errors = []
    let a = null
    try { a = json(join(dir, f)) } catch { errors.push("JSONとして読めない") }
    const shot = json(join(work, "shots", id, "manifest.json"))
    if (!t) errors.push("審査する画面にない")
    else if (!shot) errors.push("画像がない。npm run review で撮る")
    else if (shot.own !== t.own || shot.shared !== t.shared) errors.push("撮影の後にコードが変わった。npm run review で撮り直す")
    if (a && shot && t) {
      if (!a.reviewer?.trim()) errors.push("reviewer（審査したAIの名前）がない")
      const notes = new Set()
      for (const { name } of items) {
        const i = a.items?.find((x) => x.name === name)
        if (!i) { errors.push(`「${name}」がない`); continue }
        if (!["適合", "不適合", "対象外"].includes(i.verdict)) errors.push(`「${name}」の verdict は 適合、不適合、対象外 のどれか`)
        const note = (i.note ?? "").trim()
        if (note.length < 12) errors.push(`「${name}」の note に、何を見てそう判断したかを書く`)
        else if (notes.has(note)) errors.push(`「${name}」の note が、ほかの項目と同じ`)
        notes.add(note)
        // 根拠は、撮った画像か、実在するコードの行だけを認める
        const code = String(i.evidence ?? "").match(/^((?:src|src-gpui\/src|design)\/[^:]+):(\d+)$/)
        const real = shot.images[i.evidence] || (code && existsSync(join(root, code[1])) && read(join(root, code[1])).split("\n").length >= Number(code[2]))
        if (!real) errors.push(`「${name}」の evidence は、画像の名前（${Object.keys(shot.images).join("、")}）か、コードの場所（src/…:行、src-gpui/src/…:行、design/ui/…:行）`)
      }
    }
    const next = a?.next ?? []
    if (!Array.isArray(next) || next.some((n) => (n?.note ?? "").trim().length < 12)) errors.push("next（次に直すこと）は、note に場面と直し方を書いた一覧にする")
    if (errors.length) { failures++; console.log(`NG  ${id}\n${errors.map((e) => `      ${e}`).join("\n")}`); continue }
    const old = json(recordOf(id)), again = old && !old.accepted && bad(old).length
    const picked = items.map(({ name }) => { const i = a.items.find((x) => x.name === name); return { name, verdict: i.verdict, evidence: i.evidence, note: i.note.trim() } })
    const r = { reviewer: a.reviewer.trim(), round: again ? old.round + 1 : 1, own: t.own, shared: t.shared, images: shot.images, items: picked, ...(next.length && { next: next.map((n) => ({ evidence: n.evidence, note: n.note.trim() })) }) }
    save(recordOf(id), r); rmSync(join(dir, f))
    console.log(`${bad(r).length ? "NG" : "ok"}  ${id}  ${r.round}回目  不適合${bad(r).length}件${bad(r).map((i) => `\n      ${i.name}: ${i.note}（${i.evidence}）`).join("")}`)
    for (const n of r.next ?? []) console.log(`      次に直すこと: ${n.note}（${n.evidence}）`)
    if (bad(r).length) failures++
  }
  process.exit(failures ? 1 : 0)
}

if (command === "check") {
  const all = await targets(), results = all.map((t) => ({ t, ...judge(t) })), ng = results.filter((r) => !r.ok)
  for (const r of ng) console.log(`NG  ${r.t.id}  ${r.why}`)
  for (const f of existsSync(records) ? readdirSync(records) : []) if (!all.some((t) => `${t.id}.json` === f)) { ng.push({}); console.log(`NG  design/review/${f}  画面がなくなった記録。消す`) }
  for (const { t } of results) { const r = current(t); if (r?.accepted) console.log(`人が認めた不適合: ${t.id}  ${r.accepted}`) }
  const later = results.flatMap(({ t }) => (current(t)?.next ?? []).map((n) => `    ${t.id}  ${n.note}`))
  if (later.length) console.log(`次に直すこと: ${later.length}件\n${later.join("\n")}`)
  if (ng.length && ng.every((r) => r.human)) console.log(`${LIMIT}回直しても残った。利用者に画像を見せ、直すか認めるかを決めてもらう。認めるときは npm run review:accept -- <id> <理由>`)
  else if (ng.length) console.log("npm run review を実行し、表示された手順で審査する")
  console.log(ng.length ? `\n審査: ${ng.length}件の不適合` : `審査: ${all.length}画面すべてに、今のコードに対する記録がある`)
  // 3 は「人の判断待ち」。完了時の検査は、これを差し戻さない
  process.exit(!ng.length ? 0 : ng.every((r) => r.human) ? 3 : 1)
}

if (command === "accept") {
  const [id, ...reason] = args, t = (await targets()).find((x) => x.id === id)
  if (!t || !reason.length) { console.log("使い方: npm run review:accept -- 画面のid 理由"); process.exit(1) }
  const old = current(t) ?? { reviewer: "", round: 0, own: t.own, shared: t.shared, images: {}, items: [] }
  save(recordOf(id), { ...old, accepted: reason.join(" ") })
  console.log(`認めた: ${id}`)
}

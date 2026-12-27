// ブラウザで画面を開くための共通部分。audit-slop と review が使う
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { buttonWords, wordRules } from "./slop-words.mjs"

export const root = fileURLToPath(new URL("../..", import.meta.url))
/** 文書、検査、審査の記録を置く場所 */
export const design = join(root, "design")

/** 画面の中で動く。見つけたものを [{ rule, message, where }] で返す */
export function detect({ words, buttons }) {
  const found = [], originals = []
  const add = (rule, el, message) => {
    const mark = el?.closest?.("[data-ui-original]")
    const text = (el?.getAttribute?.("aria-label") || el?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 32)
    const where = el ? `<${el.tagName.toLowerCase()}> ${text}` : ""
    const reason = mark?.dataset.uiOriginal.trim()
    if (reason) originals.push(`${rule}  ${where}  ${reason}`)
    else found.push({ rule, message: mark ? "data-ui-original に理由がない" : message, where })
  }
  const all = [...document.body.querySelectorAll("*")].filter((e) => !["SCRIPT", "STYLE"].includes(e.tagName))
  const box = new Map(all.map((e) => [e, e.getBoundingClientRect()]))
  const css = new Map(all.map((e) => [e, getComputedStyle(e)]))
  const shown = all.filter((e) => { const r = box.get(e), s = css.get(e); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.opacity !== "0" && !e.closest(".sr-only") })
  const html = shown.filter((e) => !(e instanceof SVGElement))
  const own = (e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join("").trim()
  const interactive = "button,a[href],input,select,textarea,[role=button],[role=slider],[role=tab],[role=option]"
  const field = (e) => !!e.closest(".\\@container-size") // 現場表示は、文字の大きさが画面から決まる

  // どの書き方の色でも、描いて画素で読む
  const pen = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true })
  const known = new Map()
  const color = (c) => {
    if (!known.has(c)) {
      pen.clearRect(0, 0, 1, 1); pen.fillStyle = c; pen.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data, max = Math.max(r, g, b), d = max - Math.min(r, g, b)
      const hue = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 * 60 : max === g ? ((b - r) / d + 2) * 60 : ((r - g) / d + 4) * 60
      known.set(c, { a: a / 255, vivid: a > 12 && d > 40, hue })
    }
    return known.get(c)
  }

  for (const e of html) {
    const s = css.get(e), r = box.get(e), text = e.textContent.trim()
    // 左の色線。選択中の印は対象にしない
    if (!e.matches("[aria-current],[aria-selected=true],[role=slider],[role=slider] *")) {
      const w = parseFloat(s.borderLeftWidth), others = Math.max(...["Top", "Right", "Bottom"].map((k) => parseFloat(s[`border${k}Width`])))
      if (text && r.width >= 120 && r.height >= 32 && w >= 2 && w > others && color(s.borderLeftColor).vivid) add("左の色線", e, "カードの左端の色線。外すか、状態を言葉で書く")
      const p = e.parentElement, pr = p && box.get(p)
      if (!text && pr && r.width >= 2 && r.width <= 8 && pr.width >= 160 && pr.height >= 40 && r.height >= pr.height * 0.8 && Math.abs(r.left - pr.left) <= 2 && p.textContent.trim() && color(s.backgroundColor).vivid) add("左の色線", p, "カードの左端の色線。外すか、状態を言葉で書く")
    }
    // 光、グラデーション、すりガラス、脈打つ動き
    for (const pseudo of [null, "::before", "::after"]) {
      const x = pseudo ? getComputedStyle(e, pseudo) : s
      if (pseudo && x.content === "none") continue
      if (/(?<!repeating-)(?:linear|radial|conic)-gradient/.test(x.backgroundImage)) add("光とグラデーション", e, "グラデーション。1色の面にする")
      const shadow = `${x.boxShadow === "none" ? "" : x.boxShadow}${x.textShadow === "none" ? "" : `,${x.textShadow}`}`
      if ((shadow.match(/(?:rgba?|oklch|oklab|lab|lch|color)\([^)]*\)/g) ?? []).some((c) => color(c).vivid)) add("光とグラデーション", e, "色の付いた影。光って見えるので外す")
      if (x.backdropFilter && x.backdropFilter !== "none") add("光とグラデーション", e, "すりガラス。不透明な面にする")
      if (/pulse|ping|bounce|glow|shimmer/.test(x.animationName)) add("光とグラデーション", e, "目を引くための動き。状態を言葉か形で示す")
    }
    // 緑の点
    if (!text && r.width <= 14 && r.width >= 4 && Math.abs(r.width - r.height) < 1 && parseFloat(s.borderTopLeftRadius) >= r.width / 2 - 0.5 && color(s.backgroundColor).vivid && color(s.backgroundColor).hue > 90 && color(s.backgroundColor).hue < 175) add("緑の点", e, "今つながって動いているものだけに付ける。付けてよい理由を data-ui-original に書く")
    // 中身のない説明。見出しの語と決まり文句を除いて、何も残らないもの
    const label = e.previousElementSibling
    if (/^(?:P|SPAN|DIV|SMALL)$/.test(e.tagName) && label && shown.includes(label) && !e.children.length && !label.children.length && text.length <= 60) {
      const core = (t) => new Set(t.replace(/設定|変更|編集|入力|選択|表示|確認|管理|機能|画面|一覧|項目|情報|内容|以下|各種|可能|行|入|選|見|使|できます|[\p{Script=Hiragana}\p{P}\s]/gu, ""))
      const a = label.textContent.trim(), rest = [...core(text)].filter((c) => !a.includes(c))
      if (a.length >= 2 && a.length <= 24 && text.length > a.length && /[。す]$/.test(text) && !rest.length) add("同じことの説明", e, `「${a}」と同じことを言っている。外す`)
    }
    if (e.matches("input[placeholder],textarea[placeholder]") && e.labels?.[0] && e.labels[0].textContent.trim() === e.placeholder.trim()) add("同じことの説明", e, "項目名と同じ文を欄の中にも出している。外す")
    // 見出しの上の小さな文
    if (/^H[1-3]$/.test(e.tagName)) {
      const up = e.previousElementSibling ?? (e.parentElement?.firstElementChild === e ? e.parentElement.previousElementSibling : null)
      if (up && html.includes(up) && !up.matches(`h1,h2,h3,hr,table,ul,ol,dl,${interactive}`) && !up.querySelector(`h1,h2,h3,${interactive}`)) {
        const u = box.get(up), size = parseFloat(css.get(up.querySelector("*") ?? up).fontSize), t = up.textContent.trim()
        if (t && t.length <= 24 && r.top >= u.bottom - 2 && r.top - u.bottom <= 16 && Math.abs(u.left - r.left) <= 4 && size < parseFloat(s.fontSize)) add("見出しの上の小ラベル", up, "見出しだけで通じるなら外す。違う意味があるなら見出しに入れる")
      }
    }
    // スクロールバー
    if (/auto|scroll/.test(s.overflowY + s.overflowX) && (e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1) && s.scrollbarColor === "auto" && s.scrollbarWidth !== "none") add("スクロールバー", e, "端末の標準色のまま。scrollbar-color を画面の色に合わせる")
    // 矢印だけが押せる行
    if (e.matches("button,a[href]") && !text && !e.hasAttribute("aria-expanded") && e.querySelector('[class*="chevron-right"],[class*="arrow-right"]')) {
      const row = e.closest("li,tr,[role=row],article")
      if (row && row.textContent.trim() && r.width < box.get(row).width * 0.5 && css.get(row).cursor !== "pointer") add("行の押せる範囲", row, "矢印だけが押せる。行全体を押せるようにする")
    }
    // ボタンの文言
    if (e.matches("button,[role=button],a[href]") && new RegExp(`^(?:${buttons})$`).test(text)) add("ボタンの文言", e, "押すと何が起きるかを書く。「見積を依頼」「変更を保存」など")
  }

  // 文言
  for (const e of html) {
    const t = own(e)
    if (t && !e.closest("pre,code")) for (const [rule, source, flags, message] of words) if (new RegExp(source, flags).test(t)) add(rule, e, message)
  }
  // バッジ。並んだ行の半分以上に付いていれば、例外を示せていない
  const badge = (x) => { const r = box.get(x), s = css.get(x), t = x.textContent.trim(); return html.includes(x) && t && t.length <= 10 && r.height <= 28 && r.width <= 120 && parseFloat(s.borderTopLeftRadius) >= 4 && (color(s.backgroundColor).a > 0 || parseFloat(s.borderTopWidth) > 0) && !x.closest(interactive) && !x.querySelector(interactive) }
  for (const list of html.filter((e) => e.matches("ul,ol,tbody,[role=grid],[role=table],[role=rowgroup]"))) {
    const rows = [...list.children].filter((x) => x.matches("li,tr,[role=row]"))
    const marked = rows.filter((row) => [...row.querySelectorAll("*")].some((x) => badge(x)))
    if (rows.length >= 4 && marked.length >= rows.length / 2) add("バッジ", list, `${rows.length}行のうち${marked.length}行に付いている。遅延などの例外だけに付け、ふだんの状態は文字で書く`)
  }
  // 重なった面
  if (html.filter((e) => e.matches("[aria-modal=true],[data-modal],dialog[open]")).length > 1) add("重なった面", html.findLast((e) => e.matches("[aria-modal=true],[data-modal],dialog[open]")), "ダイアログの上にダイアログがある。同じ面の中で続けるか、画面にする")
  // 文字の大きさ
  const texts = html.filter((e) => own(e) && !field(e) && !e.closest("svg,pre,code,kbd"))
  const sizes = (list) => [...new Set(list.map((e) => css.get(e).fontSize))].sort()
  if (sizes(texts).length > 5) add("文字の大きさ", document.body, `${sizes(texts).length}種類ある（${sizes(texts).join("、")}）。役割ごとに1つ、5種類までにする`)
  for (const [name, q] of [["画面名", "h1"], ["見出し", "h2"], ["小見出し", "h3"], ["ボタン", "button"]]) {
    const list = texts.filter((e) => e.matches(q) && !(q === "button" && e.matches("[role]"))), z = sizes(list)
    if (z.length > 1) add("文字の大きさ", list.find((e) => css.get(e).fontSize === z[1]), `${name}が${z.length}種類の大きさで出ている（${z.join("、")}）`)
  }
  // アイコンの線
  const strokes = [...new Set(shown.filter((e) => e.matches("svg.lucide")).map((e) => e.getAttribute("stroke-width")))]
  if (strokes.length > 1) add("アイコン", shown.find((e) => e.matches("svg.lucide") && e.getAttribute("stroke-width") === strokes[1]), `線の太さが混ざっている（${strokes.join("、")}）`)
  // 操作の種類。画面どうしで見比べるために返す
  const controls = html.filter((e) => e.matches("[role=switch],[role=checkbox],input[type=checkbox]")).map((e) => {
    const by = e.getAttribute("aria-labelledby")
    return { name: (e.getAttribute("aria-label") || (by && document.getElementById(by)?.textContent) || e.labels?.[0]?.textContent || "").trim(), role: e.getAttribute("role") ?? "checkbox" }
  }).filter((c) => c.name)
  for (const c of controls) if (c.role === "checkbox" && /(?:知らせる|通知(?:する)?|有効(?:にする)?|自動で.+|許可(?:する)?)$/.test(c.name)) add("操作の形", document.body, `「${c.name}」は入と切の設定。Switch を使う`)
  return { found, originals, controls }
}
export const options = { words: wordRules.map(([rule, re, message]) => [rule, re.source, re.flags, message]), buttons: buttonWords }

/** src/main.tsx に登録した画面。並び順もそのまま。1画面を1行で { id: "…", name: "…", component: … } と書く */
const registered = () => { const main = readFileSync(join(root, "src/main.tsx"), "utf8"); return main.includes('design/catalog/app"') ? main + readFileSync(join(design, "catalog/app.tsx"), "utf8") : main }
export const screens = () => [...registered().matchAll(/\{ id: "([\w-]+)", name: "([^"]+)",[^\n]*?\bcomponent: (\w+)/g)].map(([, id, name, component]) => ({ id, name, component }))

/** 開いた状態の撮り方など。design/review.config.mjs に書く */
export const config = async () => (await import(pathToFileURL(join(design, "review.config.mjs")).href)).default

export async function serve() {
  const { createServer } = await import("vite")
  const server = await createServer({ root, logLevel: "error", server: { port: 0, host: "127.0.0.1" } })
  await server.listen()
  return { url: `http://127.0.0.1:${server.httpServer.address().port}/`, close: () => server.close() }
}

export async function launch() {
  const { chromium } = await import("playwright-core")
  const cache = join(homedir(), ".cache/ms-playwright")
  const saved = existsSync(cache) ? readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => b.slice(9) - a.slice(9)).flatMap((d) => ["chrome-linux64", "chrome-linux"].map((x) => join(cache, d, x, "chrome"))).filter(existsSync) : []
  // Windows には Edge が、CI には Chrome が入っている
  for (const o of [process.env.BROWSER_PATH && { executablePath: process.env.BROWSER_PATH }, { channel: "chrome" }, { channel: "msedge" }, ...saved.map((executablePath) => ({ executablePath }))].filter(Boolean))
    try { return await chromium.launch(o) } catch { /* 次の候補を試す */ }
  console.error("Chrome か Edge が見つからない。場所を環境変数 BROWSER_PATH で指定する"); process.exit(1)
}

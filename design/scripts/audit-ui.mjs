// 画面コードの機械検査。細かな規則は文書に書かず、ここに集めて自動で調べる。
// 使い方: npm run audit:ui
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { buttonWords, wordRules } from "./slop-words.mjs"

const root = fileURLToPath(new URL("../..", import.meta.url))
let failures = 0
const fail = (where, message) => { failures++; console.log(`NG  ${where}  ${message}`) }

/* ---------- 1. コントラスト比 ---------- */
const css = readFileSync(join(root, "design/ui/styles/tokens.css"), "utf8")
const parse = (s) => s.match(/oklch\(([\d.]+) ([\d.]+) ([\d.]+)/).slice(1).map(Number)
const colors = {}
for (const [, name, light, dark] of css.matchAll(/--color-([\w-]+): light-dark\((oklch\([^)]*\)), (oklch\([^)]*\))\)/g))
  colors[name] = { ライト: parse(light), ダーク: parse(dark) }

function luminance([L, C, h], name) {
  const r = (h * Math.PI) / 180, a = C * Math.cos(r), b = C * Math.sin(r)
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
  if (rgb.some((v) => v < -0.002 || v > 1.002)) fail("tokens.css", `${name} がsRGBの範囲外`)
  const [R, G, B] = rgb.map((v) => Math.min(1, Math.max(0, v)))
  return 0.2126 * R + 0.7152 * G + 0.0722 * B
}
// 現場表示の色は明暗で変えない
for (const [, name, v] of css.matchAll(/--color-(andon-[\w-]+): (oklch\([^)]*\))/g)) colors[name] = { ライト: parse(v), ダーク: parse(v) }
const planes = ["bg", "surface", "raised", "hover", "selected"]
const pairs = [
  ...["text", "text-muted", "brand", "danger", "warning"].flatMap((f) => planes.map((b) => [f, b, 4.5])),
  ["danger", "danger-subtle", 4.5], ["text", "danger-subtle", 4.5],
  ["on-primary", "primary", 4.5], ["on-primary", "primary-hover", 4.5], ["on-primary", "primary-active", 4.5],
  ...planes.map((b) => ["border-control", b, 3]), ["brand", "range", 4.5], ["danger", "range", 3], ["border-control", "range", 3],
  ...["stop", "stop-dim", "run", "setup", "off"].map((b) => ["andon-light", `andon-${b}`, 4.5]),
  ["andon-dark", "andon-call", 7],
  ...["run", "setup", "off"].map((b) => ["text", `state-${b}`, 4.5]), ["on-stop", "state-stop", 4.5], ["on-call", "state-call", 4.5],
]
for (const mode of ["ライト", "ダーク"]) {
  let min = [Infinity]
  for (const [f, b, need] of pairs) {
    const [x, y] = [f, b].map((n) => luminance(colors[n][mode], n)).sort((p, q) => q - p)
    const ratio = (x + 0.05) / (y + 0.05)
    if (ratio < need) fail("tokens.css", `${mode} ${f} / ${b} = ${ratio.toFixed(2)}（必要 ${need}）`)
    if (need === 4.5 && ratio < min[0]) min = [ratio, f, b]
  }
  console.log(`コントラスト ${mode}: 文字の最小値 ${min[0].toFixed(2)}（${min[1]} / ${min[2]}）`)
}

/* ---------- 2. コードと文言 ---------- */
const rules = [
  [/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b(?=["'`;\s])|\b(?:rgb|hsl|oklch)a?\(/, "生の色指定。tokens.css の色を使う"],
  [/(?<![\w])[a-z][\w-]*-\[[^\]]+\](?!:)/, "任意値クラス。トークンにない寸法は使わない"],
  [/\b(?:-?(?:p|m|gap|space)[trblxyse]?(?:-[xy])?)-(?:5|7|9|10|11|14|16|20|24|\d+\.5)\b/, "7段階にない余白"],
  [/\b(?:italic|uppercase|tracking-\w+|font-(?:thin|light|medium|semibold|extrabold|black))\b/, "和文に使わない書体指定"],
  [/\b(?:bg-gradient|bg-linear|from-|via-|backdrop-blur|drop-shadow|shadow-(?!overlay|control|none))/, "グラデーション、すりガラス、余分な影"],
  [/\b(?:transition-all|duration-\d+|animate-(?:pulse|bounce|ping))\b/, "トークンにない動き。transition-colors、press、duration-move などを使う"],
  [/\bz-\d+\b/, "数値の重なり順。z-sticky などを使う"],
  [/(?<![\w-])(?:bg|text|border|ring|fill|stroke)-(?:background|foreground|card|popover|secondary|muted|accent|destructive|input|ring)(?![\w-])/, "shadcnの色名。tokens.css の名前へ置き換える"],
  [/["'>](?:Submit|Cancel|Save|Delete|Edit|Close|Search|Loading|No data|Error|OK)(?:\.{3}|…)?["'<]/, "英語のUI文言"],
  ...wordRules.map(([, re, message]) => [re, message]),
  [new RegExp(`>\\s*(?:${buttonWords})\\s*</(?:Button|button|AndonButton)>`), "ボタンの文言。押すと何が起きるかを書く"],
  [/\bborder-[ls]-(?:4|8)\b/, "カードの左端の色線"],
  [/(?<!repeating-)(?:linear|radial|conic)-gradient\(/, "グラデーション。1色の面にする"],
  [/from "(?:react-icons|@heroicons|@tabler\/icons|@phosphor-icons|@mui\/icons|@fortawesome)/, "アイコンは lucide-react にそろえる"],
  [/[０-９Ａ-Ｚａ-ｚ！]/, "全角英数字または感嘆符"],
  [/が効|を効か|効いて|担保|俯瞰|可視化|一気通貫|シームレス|直感的|洗練|パワフル|次世代|最適化|ハブ|司令塔/, "空虚な語"],
  [/正本|整合性|冪等|粒度|差分吸収|フォールバック|ハンドリング|トリガー|スコープ|ペイロード|エンティティ|オブジェクト|アイテム/, "設計用語"],
  [/ようこそ|始めましょう|あなたの|正常に.{0,6}されました|問題が発生|することができ|を行う|を行い|を実施/, "翻訳調または冗長な言い回し"],
  [/["'>]?(?:消去|作成|変更)(?:する)?["'<]/, "用語の揺れ。「削除」「追加」「編集」に統一"],
]
const files = []
const walk = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p)
    else if (/\.(tsx?|css)$/.test(e.name) && e.name !== "tokens.css") files.push(p)
  }
}
for (const dir of ["src", "design/ui", "design/catalog"]) walk(join(root, dir))
/** 画面のコード。部品（design/ui）と分けて調べる */
const isScreen = (name) => /^(?:src|design\/catalog)\//.test(name)
for (const file of files) {
  const source = readFileSync(file, "utf8")
  source.split("\n").forEach((raw, i) => {
    const line = raw.replace(/\bkey === "\w+"/g, "").replace(/\/\/ .*$|\/\*.*?\*\/|^\s*\*.*$/g, "")
    if (raw.includes("audit-ignore")) return
    for (const [re, message] of rules) {
      const hit = line.match(re)
      if (hit) fail(`${relative(root, file)}:${i + 1}`, `${message}: ${hit[0]}`)
    }
  })
  const name = relative(root, file)
  // 読み込みの見せ方は部品が持つ。画面ごとに作ると、形と出るまでの時間がばらばらになる
  if (isScreen(name) && /LoaderCircle|animate-spin|Skeleton/.test(source)) fail(name, "読み込みの表示を画面で作っている。Button の loading、Grid の loading、LoadingMessage を使う")
  let depth = 0
  for (const [tag, close] of source.matchAll(/<(\/)?Dialog\b(?:[^>]|=>)*>/g)) { depth += close ? -1 : tag.endsWith("/>") ? 0 : 1; if (depth > 1) { fail(name, "ダイアログの中にダイアログがある"); break } }
  // Enterを扱うファイルは、IME変換中の判定を必ず通す
  if (/(?:key|code) [!=]== ["']Enter["']/.test(source) && !/isComposing\(/.test(source))
    fail(relative(root, file), "Enterの処理に isComposing() の判定がない")
}

/* ---------- 3. 部品の使用 ---------- */
// どの画面でも同じに動いてほしい基本の部品だけを調べる。表、図、スライダー、タブなど、画面の主役になるものと画面の枠は自由に作ってよい
// 素の要素を見つけたら、使える部品を示す。意図して自作したものは、開始タグの中か直前の行に
// 「ui-original: 理由」と書けば適合になる。理由は最後に一覧で出し、design/AUDIT_CHECKLIST.md の手順で見直す
const instead = {
  button: ["Button、IconButton、CountLink、AndonButton", "button"], input: ["Input、NumberInput、SearchInput、Checkbox など", "input"], textarea: ["Textarea、InlineEdit", "input"], select: ["Select、Combobox", "input"],
  dialog: ["Dialog", "dialog"], alertdialog: ["Dialog", "dialog"], checkbox: ["Checkbox、CheckList", "check-list"], switch: ["Switch", "switch"],
  listbox: ["Select、Combobox", "combobox"], combobox: ["Combobox", "combobox"], menu: ["Menu", "menu"], tooltip: ["Tooltip", "button"],
}
/** 開始タグの終わりまでを取り出す。属性の {} の中にある > は数えない */
const openTag = (s, from) => {
  let depth = 0
  for (let i = from; i < s.length; i++) {
    if (s[i] === "{") depth++
    else if (s[i] === "}") depth--
    else if (s[i] === ">" && !depth) return s.slice(from, i + 1)
  }
  return s.slice(from)
}
const originals = [], used = new Map()
let uses = 0
const screens = files.filter((f) => isScreen(relative(root, f)) && f.endsWith(".tsx"))
for (const file of screens) {
  const source = readFileSync(file, "utf8"), lines = source.split("\n"), name = relative(root, file)
  const check = (index, found, [use, sample], tag = "") => {
    const line = source.slice(0, index).split("\n").length
    const note = `${lines[line - 2] ?? ""}\n${tag || lines[line - 1]}`.match(/ui-original:?\s*([^\n]*?)\s*(?:\*\/|\n|$)/)
    if (note?.[1]) originals.push(`${name}:${line}  ${found}  ${note[1]}`)
    else if (note) fail(`${name}:${line}`, `${found}: ui-original に理由がない`)
    else fail(`${name}:${line}`, `${found}: ${use} を使う（見本 design/catalog/samples/${sample}.${sample === "index" ? "ts" : "tsx"}）。意図した違いなら ui-original: 理由 を書く`)
  }
  for (const m of source.matchAll(/<([a-z]\w*)(?=[\s>])/g)) {
    const tag = openTag(source, m.index), role = tag.match(/\brole="(\w+)"/)?.[1]
    if (instead[role]) check(m.index, `role="${role}"`, instead[role], tag)
    // 役割を付け替えた要素（つまみ、タブ、行など）は、主役の部品の材料とみなす
    else if (instead[m[1]] && !role && !/\btype="range"/.test(tag)) check(m.index, `<${m[1]}>`, instead[m[1]], tag)
  }
  for (const m of source.matchAll(/from "(?:radix-ui|@radix-ui\/[\w-]+)"/g)) check(m.index, "radix-ui の直接利用", ["design/ui の部品", "index"])
  for (const m of source.matchAll(/\b(?:window\.)?(?:alert|confirm|prompt)\("/g)) check(m.index, m[0].slice(0, -2), ["Dialog、useToast", "dialog"])
  for (const [, names] of source.matchAll(/import \{([^}]*)\} from "@ui\//g))
    for (const n of names.split(",").map((x) => x.trim())) if (/^[A-Z]/.test(n)) { used.set(n, (used.get(n) ?? new Set()).add(name)); uses += name.startsWith("src/") ? source.split(new RegExp(`<${n}\\b`)).length - 1 : 0 }
}

// 部品、見本、一覧、文書がそろっているか
const read = (p) => readFileSync(join(root, p), "utf8")
const listed = [...read("design/catalog/samples/index.ts").matchAll(/\{ file: "([\w-]+)"/g)].map((m) => m[1])
const existing = readdirSync(join(root, "design/catalog/samples")).filter((f) => f.endsWith(".tsx")).map((f) => f.slice(0, -4))
const spec = read("design/COMPONENT_SPEC.md"), docs = spec + read("design/ANDON_SPEC.md") + read("design/DESIGN.md")
for (const s of existing) {
  if (!listed.includes(s)) fail(`design/catalog/samples/${s}.tsx`, "design/catalog/samples/index.ts の一覧にない")
  if (!spec.includes(`\`${s}\``)) fail(`design/catalog/samples/${s}.tsx`, "design/COMPONENT_SPEC.md の見本の欄にない")
}
for (const s of listed) if (!existing.includes(s)) fail("design/catalog/samples/index.ts", `見本のファイルがない: ${s}.tsx`)
const entries = read("src/main.tsx") + read("design/catalog/main.tsx")
const shared = files.filter((f) => /^design\/ui\/.*\.tsx$/.test(relative(root, f))).map((f) => [relative(root, f), readFileSync(f, "utf8")])
for (const [file, source] of shared)
  for (const [, n] of source.matchAll(/^export (?:const|function) ([A-Z][a-z]\w*)/gm)) {
    // ほかの部品の材料と、アプリの入口で1回だけ使うものは、見本がなくてよい
    if (shared.some(([f, s]) => f !== file && new RegExp(`<${n}\\b`).test(s)) || new RegExp(`<${n}\\b`).test(entries)) continue
    if (![...(used.get(n) ?? [])].some((f) => f.startsWith("design/catalog/"))) fail(file, `${n} の見本が design/catalog/samples にない`)
    if (!docs.includes(n)) fail(file, `${n} が design/COMPONENT_SPEC.md にない`)
  }
console.log(`部品: 画面で${uses}か所に使用、見本${existing.length}件`)
if (originals.length) console.log(`意図して自作した部分: ${originals.length}か所\n${originals.map((o) => `    ${o}`).join("\n")}`)

/* ---------- 4. CSSが生成されないクラス ---------- */
// トークン名の打ち間違いや登録もれは、エラーにならず見た目だけが崩れる。ビルド結果と照合する
const dist = join(root, "dist/assets")
if (existsSync(dist)) {
  const built = readdirSync(dist).filter((f) => f.endsWith(".css")).map((f) => readFileSync(join(dist, f), "utf8")).join("").replaceAll("\\", "")
  const utility = /^(?:[\w-]+(?:\[[^\]]*\])?:)*-?(?:[pm][xytblr]?|[wh]|gap|text|bg|border|rounded|flex|grid|col|row|min|max|basis|size|inset|top|left|right|bottom|z|animate|shadow|items|justify|self|overflow|whitespace|font|scroll|cursor|select|touch|aspect|opacity|fill|stroke|transition)-[\w./()-]+$/
  for (const file of files.filter((f) => f.endsWith(".tsx")))
    for (const [, text] of readFileSync(file, "utf8").matchAll(/["`]([^"`\n]*)["`]/g))
      for (const c of text.split(/\s+/)) if (utility.test(c) && !built.includes(`.${c}`)) fail(relative(root, file), `CSSにないクラス: ${c}`)
} else console.log("クラスの照合: 省略（先に npm run build を実行する）")

console.log(`コード: ${files.length}ファイルを検査`)
console.log(failures ? `\n${failures}件の不適合` : "\n不適合なし")
process.exit(failures ? 1 : 0)

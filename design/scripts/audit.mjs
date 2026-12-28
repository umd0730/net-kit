// 画面コードの機械検査。細かな規則は文書に書かず、ここに集めて自動で調べる。
// 使い方: npm run audit。検査を変えたら npm run audit -- --self-test で、悪い例を見つけ、よい例を指摘しないことを確かめる
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../..", import.meta.url))
let failures = 0
const fail = (where, message) => { failures++; console.log(`NG  ${where}  ${message}`) }

/* ---------- 1. コントラスト比 ---------- */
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
function contrast() {
  const css = readFileSync(join(root, "design/tokens.css"), "utf8")
  const parse = (s) => s.match(/oklch\(([\d.]+) ([\d.]+) ([\d.]+)/).slice(1).map(Number)
  const colors = {}
  for (const [, name, light, dark] of css.matchAll(/--color-([\w-]+): light-dark\((oklch\([^)]*\)), (oklch\([^)]*\))\)/g))
    colors[name] = { 明: parse(light), 暗: parse(dark) }
  const planes = ["bg", "surface", "raised", "hover", "selected"]
  const pairs = [
    ...["text", "text-muted", "brand", "danger", "warning"].flatMap((f) => planes.map((b) => [f, b, 4.5])),
    ["on-primary", "primary", 4.5], ["on-primary", "primary-hover", 4.5], ["on-primary", "primary-active", 4.5],
    ...planes.map((b) => ["border-control", b, 3]),
  ]
  for (const mode of ["明", "暗"]) {
    let min = [Infinity]
    for (const [f, b, need] of pairs) {
      const [x, y] = [f, b].map((n) => luminance(colors[n][mode], n)).sort((p, q) => q - p)
      const ratio = (x + 0.05) / (y + 0.05)
      if (ratio < need) fail("tokens.css", `${mode} ${f} / ${b} = ${ratio.toFixed(2)}（必要 ${need}）`)
      if (need === 4.5 && ratio < min[0]) min = [ratio, f, b]
    }
    console.log(`コントラスト ${mode}: 文字の最小値 ${min[0].toFixed(2)}（${min[1]} / ${min[2]}）`)
  }
}

/* ---------- 2. 色、寸法、文言 ---------- */
const code = [
  [/\b(?:rgb|rgba|hsla|hsl)\(\s*(?:0x|[\d.])/, "生の色指定。design/tokens.css の色を使う"],
  [/\bpx\(\d{2,}\.?\)/, "生の寸法。design/tokens.css の寸法を使う"],
]
const words = [
  [/さあ、|しましょう|してみませんか|かんたん|ワンクリック|まるごと|魔法|スマートに|加速(?:する|させ)|解き放/, "ひねった言い回し。機能か操作をそのまま書く"],
  [/\p{Emoji_Presentation}|[\u2600-\u27BF]/u, "絵文字や記号の代用"],
  [/[０-９Ａ-Ｚａ-ｚ！]/, "全角英数字または感嘆符"],
  [/が効|を効か|効いて|担保|俯瞰|可視化|一気通貫|シームレス|直感的|洗練|パワフル|次世代|最適化|ハブ|司令塔/, "空虚な語"],
  [/正本|整合性|冪等|粒度|差分吸収|フォールバック|ハンドリング|トリガー|スコープ|ペイロード|エンティティ|オブジェクト|アイテム/, "設計用語"],
  [/ようこそ|始めましょう|あなたの|正常に.{0,6}されました|問題が発生|することができ|を行う|を行い|を実施/, "翻訳調または冗長な言い回し"],
  [/^(?:消去|作成|変更)(?:する)?$/, "用語の揺れ。「削除」「追加」「編集」に統一"],
  [/^(?:Submit|Cancel|Save|Delete|Edit|Close|Search|Loading|No data|Error|OK|Ok|はい|いいえ|実行|確定|決定|了解|こちら|もっと見る)(?:\.{3}|…)?$/, "英語のUI文言か、押すと何が起きるかわからない文言"],
]
/** 1行分の指摘。ui-original: 理由 か audit-ignore を書いた行は、意図したものとして外す */
export function inspect(raw, previous = "") {
  if (/audit-ignore|ui-original: \S/.test(raw + previous)) return []
  const strings = [...raw.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1])
  const line = raw.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/\/\/.*$/, "")
  if (/^\s*\/\//.test(raw)) return []
  return [
    ...code.filter(([re]) => re.test(line)).map(([re, message]) => `${message}: ${line.match(re)[0]}`),
    ...strings.flatMap((s) => words.filter(([re]) => re.test(s)).map(([re, message]) => `${message}: ${s.match(re)[0]}`)),
  ]
}

if (process.argv.includes("--self-test")) {
  const wrong = ['.child("始めましょう")', 'control("a", "OK")', ".bg(rgba(0x112233ff))", ".w(px(240.))", 'status("正常に保存されました")', '"保存！"']
  const right = ['control("a", "保存")', ".w(px(WIDTH_PANE))", "// OK！", 'status("台帳を保存しました")', ".border(px(1.))"]
  for (const line of wrong) if (!inspect(line).length) fail("悪い例", `見つからない: ${line}`)
  for (const line of right) if (inspect(line).length) fail("よい例", `指摘した: ${line}`)
  console.log(failures ? "検査が正しくない" : "検査の確認: 悪い例を見つけ、よい例を指摘しない")
  process.exit(failures ? 1 : 0)
}

contrast()
// 見本のデータは製品に入らない。色の変換の試験だけは生の色を持つ
const files = [...readdirSync(join(root, "src")).filter((f) => f.endsWith(".rs") && f !== "review.rs").map((f) => `src/${f}`), ...readdirSync(join(root, "core/src")).filter((f) => f.endsWith(".rs")).map((f) => `core/src/${f}`)]
const originals = []
for (const file of files) {
  const lines = readFileSync(join(root, file), "utf8").split(/^#\[cfg\(test\)\]/m)[0].split("\n")
  lines.forEach((raw, i) => {
    for (const message of inspect(raw, lines[i - 1])) fail(`${file}:${i + 1}`, message)
    const reason = raw.match(/ui-original:\s*(.*)$/)
    if (reason) reason[1] ? originals.push(`${file}:${i + 1}  ${reason[1]}`) : fail(`${file}:${i + 1}`, "ui-original に理由がない")
  })
}
if (originals.length) console.log(`意図して自作した部分: ${originals.length}か所\n${originals.map((o) => `    ${o}`).join("\n")}`)
console.log(`コード: ${files.length}ファイルを検査`)
console.log(failures ? `\n${failures}件の不適合` : "\n不適合なし")
process.exit(failures ? 1 : 0)

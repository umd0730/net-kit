// メーカーの一覧を作り直す。使い方: npm pack oui-data で取り出したフォルダを渡す
//   node src-tauri/core/data/update-oui.mjs <package フォルダ> <一覧の日付 YYYY/MM/DD>
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { gzipSync } from "node:zlib"

const [from, date] = process.argv.slice(2)
if (!from || !/^\d{4}\/\d{2}\/\d{2}$/.test(date ?? "")) { console.error("使い方: node update-oui.mjs <package フォルダ> <YYYY/MM/DD>"); process.exit(1) }
const data = JSON.parse(readFileSync(join(from, "index.json"), "utf8"))
const lines = Object.entries(data).map(([k, v]) => `${k}\t${v.split("\n")[0].trim()}`).filter((l) => !/\t(?:|IEEE Registration Authority)$/.test(l)).sort()
writeFileSync(new URL("./oui.tsv.gz", import.meta.url), gzipSync(`# ${date}\n${lines.join("\n")}\n`, { level: 9 }))
console.log(`${lines.length}件`)

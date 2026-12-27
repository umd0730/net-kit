import type { KeyboardEvent as ReactKeyboardEvent } from "react"

/**
 * 日本語入力の変換中なら true。Enter や Tab で確定・送信する処理は、必ず最初にこれを確認する。
 * keyCode 229 は、変換確定のEnterで isComposing が false になるブラウザへの対策。
 */
export function isComposing(e: ReactKeyboardEvent | KeyboardEvent) {
  return ("nativeEvent" in e ? e.nativeEvent : e).isComposing || e.keyCode === 229
}

/** 全角英数字と記号を半角にする。数値、型番、アドレスの入力に使う */
export function toHalfWidth(s: string) {
  return s.normalize("NFKC").replace(/[−ー―‐]/g, "-").trim()
}

/** 検索の文字が、どれかの値に含まれるか。全角と半角、大文字と小文字を区別しない */
export const matches = (query: string, ...values: string[]) => toHalfWidth(values.join(" ")).toLowerCase().includes(toHalfWidth(query).toLowerCase())

/** 「１，２００」のような入力も数値として読む。空欄は null、数値でなければ undefined */
export function parseNumber(s: string): number | null | undefined {
  const t = toHalfWidth(s).replaceAll(",", "")
  if (t === "") return null
  const n = Number(t)
  return Number.isFinite(n) ? n : undefined
}

/** 「3/5」「20270305」「2027-3-5」を YYYY/MM/DD にする。日付でなければ undefined */
export function parseDate(s: string, today = new Date()): string | null | undefined {
  const t = toHalfWidth(s)
  if (t === "") return null
  const m = t.match(/^(\d{4})(\d{2})(\d{2})$/) ?? t.match(/^(?:(\d{4})[/.-])?(\d{1,2})[/.-](\d{1,2})$/)
  if (!m) return undefined
  const [month, day] = [Number(m[2]), Number(m[3])]
  let year = m[1] ? Number(m[1]) : today.getFullYear()
  // 年を省いた日付が半年以上前になるときは、翌年とみなす
  if (!m[1] && new Date(year, month - 1, day).getTime() < today.getTime() - 182 * 86_400_000) year++
  const d = new Date(year, month - 1, day)
  if (d.getMonth() !== month - 1 || d.getDate() !== day) return undefined
  return `${year}/${String(month).padStart(2, "0")}/${String(day).padStart(2, "0")}`
}

/** 「930」「9:30」「9時30分」「9時」を HH:mm にする。時刻でなければ undefined */
export function parseTime(s: string): string | null | undefined {
  const t = toHalfWidth(s)
  if (t === "") return null
  const m = t.match(/^(\d{1,2})[:時](\d{1,2})?分?$/) ?? t.match(/^(\d{1,2})(\d{2})$/)
  if (!m || Number(m[1]) > 23 || Number(m[2] ?? 0) > 59) return undefined
  return `${m[1].padStart(2, "0")}:${(m[2] ?? "").padStart(2, "0")}`
}

/** Excelに貼り付けられるタブ区切りにする。負号は数値として読まれるよう - に戻す */
export const toTsv = (rows: string[][]) => rows.map((r) => r.map((c) => c.replace(/[\t\n]/g, " ").replace(/^−(?=\d)/, "-")).join("\t")).join("\n")
export const fromTsv = (s: string) => s.replace(/\r/g, "").replace(/\n$/, "").split("\n").map((l) => l.split("\t"))

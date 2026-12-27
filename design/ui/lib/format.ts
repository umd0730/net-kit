const int = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 0 })
const pad = (n: number) => String(n).padStart(2, "0")

/** 1,200 */
export const formatInt = (n: number) => int.format(n)
/** 小数点以下の桁数を固定。列の中で桁位置を揃えるため。負号は + と同じ幅の − を使う */
export const formatFixed = (n: number, digits: number) =>
  new Intl.NumberFormat("ja-JP", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n).replace("-", "−")
/** +12 / −3 / 0 */
export const formatSigned = (n: number, digits = 0) => {
  const abs = formatFixed(Math.abs(n), digits)
  if (Number(Math.abs(n).toFixed(digits)) === 0) return abs
  return (n > 0 ? "+" : "−") + abs
}
/** HH:mm */
export const formatTime = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
/** HH:mm:ss 取得時刻のように秒が必要な場合だけ使う */
export const formatTimeSec = (d: Date) => `${formatTime(d)}:${pad(d.getSeconds())}`
/** YYYY/MM/DD */
export const formatDate = (d: Date) => `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`
/** YYYY/MM/DD の文字列どうしの日数差 */
export const daysBetween = (from: string, to: string) =>
  Math.round((new Date(to.replaceAll("/", "-")).getTime() - new Date(from.replaceAll("/", "-")).getTime()) / 86_400_000)

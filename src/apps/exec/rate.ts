import { formatFixed, formatSigned } from "@ui/lib/format"

/** 棒と分布の目盛りの下限（%）。桁違いの原価を1件打っても、ほかの案件を読めるままにする。これより低い値は端に置き、数字で示す */
export const FLOOR = -100
/** 粗利率と差の文字。桁違いの値も、列と見出しに収まる形で出す */
export const percent = (n: number) => (n < -999 ? "−999未満" : formatFixed(n, 1))
export const signed = (n: number) => (n < -999 ? "−999未満" : formatSigned(n, 1))

// 通信テストで送受信するデータと、文字、16進数の相互の読み替え
export type Encoding = "utf-8" | "shift_jis"
const NAMES = ["NUL", "SOH", "STX", "ETX", "EOT", "ENQ", "ACK", "BEL", "BS", "TAB", "LF", "VT", "FF", "CR", "SO", "SI", "DLE", "DC1", "DC2", "DC3", "DC4", "NAK", "SYN", "ETB", "CAN", "EM", "SUB", "ESC", "FS", "GS", "RS", "US"]

let table: Map<string, number[]> | null = null
/** ブラウザは Shift_JIS への変換を持たないので、読む方の変換から逆引きの表を作る */
function sjis() {
  if (table) return table
  const d = new TextDecoder("shift_jis"), m = new Map<string, number[]>()
  const put = (b: number[]) => { const c = d.decode(new Uint8Array(b)); if ([...c].length === 1 && c !== "\ufffd" && !m.has(c)) m.set(c, b) }
  for (let i = 0; i < 256; i++) put([i])
  for (let a = 0x81; a <= 0xfc; a++) if (a < 0xa0 || a > 0xdf) for (let b = 0x40; b <= 0xfc; b++) if (b !== 0x7f) put([a, b])
  return (table = m)
}
export const toHex = (b: Iterable<number>) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("")
export const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16))

/** 文字を送るデータにする。<STX> のような制御文字の名前と <0x1F> の形を1バイトに直す。欄の中の改行は CR LF にする */
export function encodeText(text: string, enc: Encoding): { hex: string } | { error: string } {
  const out: number[] = []
  for (const [part] of text.replace(/\r?\n/g, "\r\n").matchAll(/<(?:[A-Z][A-Z0-9]{1,2}|0x[0-9a-fA-F]{2})>|[\s\S]/gu)) {
    const name = part.length > 2 ? part.slice(1, -1) : "", i = NAMES.indexOf(name)
    if (i >= 0) out.push(i)
    else if (name === "DEL") out.push(127)
    else if (name.startsWith("0x")) out.push(parseInt(name.slice(2), 16))
    else if (enc === "utf-8") out.push(...new TextEncoder().encode(part))
    else for (const c of part) { const b = sjis().get(c); if (!b) return { error: `「${c}」は Shift_JIS にない文字です` }; out.push(...b) }
  }
  return { hex: toHex(out) }
}
/** 「02 30 31 03」「0x02,0x30」を読む */
export function encodeHex(text: string): { hex: string } | { error: string } {
  const words = text.normalize("NFKC").replace(/0x/gi, " ").split(/[\s,、]+/).filter(Boolean), hex = words.map((w) => (w.length === 1 ? `0${w}` : w)).join("").toLowerCase()
  if (/[^0-9a-f]/.test(hex)) return { error: "0〜9 と A〜F で入力してください" }
  return words.some((w) => w.length > 1 && w.length % 2) ? { error: "2桁ずつ入力してください" } : { hex }
}
export function decode(hex: string, enc: Encoding) {
  // 制御文字は <STX> の形で見せる。そのまま入力欄に戻しても同じデータになる
  return new TextDecoder(enc).decode(fromHex(hex)).replace(/[\u0000-\u001f\u007f]/g, (c) => `<${c === "\u007f" ? "DEL" : NAMES[c.charCodeAt(0)]}>`)
}
export const spaced = (hex: string) => (hex.toUpperCase().match(/../g) ?? []).join(" ")

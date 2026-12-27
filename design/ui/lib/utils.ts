import { clsx, type ClassValue } from "clsx"
import { extendTailwindMerge } from "tailwind-merge"

// 独自トークン名を登録しないと、text-body と text-text のような組み合わせで片方が消える
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ["axis", "body", "heading", "figure", "touch", "andon-name", "andon-number", "andon-hero"],
      radius: ["mark", "control", "overlay"],
      shadow: ["control", "overlay"],
      spacing: ["check", "switch", "control", "row", "bar", "touch", "palette", "nav", "rail", "menu", "pane", "dialog", "field-sm", "field-md", "field-lg", "button", "prose"],
    },
  },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** キーの表示。"mod+k" のように書く */
export function Kbd({ keys }: { keys: string }) {
  const names: Record<string, string> = { mod: "Ctrl", shift: "Shift", alt: "Alt", enter: "Enter", esc: "Esc", space: "Space", "-": "−" }
  return (
    <kbd className="inline-flex shrink-0 gap-1 font-sans text-axis text-text-muted">
      {(keys === "+" ? ["+"] : keys.split("+")).map((k) => <span key={k} className="flex h-4 min-w-4 items-center justify-center rounded-mark border border-border-strong px-1 leading-none">{names[k] ?? k.toUpperCase()}</span>)}
    </kbd>
  )
}

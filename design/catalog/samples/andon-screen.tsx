import { AndonScreen, AndonTile } from "@ui/andon/andon"

const machines = [
  { name: "プレス1", kind: "run", word: "運転" },
  { name: "プレス2", kind: "stop", word: "停止", minutes: 3 },
  { name: "脱脂", kind: "call", word: "呼出", minutes: 2 },
  { name: "化成", kind: "setup", word: "段取り", minutes: 22 },
] as const

/** 全面を状態の表示に使う。閉じるボタンと Esc で back の画面へ戻る */
export default function AndonScreenSample() {
  return (
    <AndonScreen title="設備アンドン" back="catalog-andon">
      <div className="grid h-full grid-cols-2 grid-rows-2 gap-2">
        {machines.map((m) => <AndonTile key={m.name} {...m} waiting={m.kind === "stop"} />)}
      </div>
    </AndonScreen>
  )
}

// 調査の実行。複数を並べて動かし、画面を離れても続ける
import { call, failure, stream, type Failure } from "./api"
import { Shared, useShared } from "./store"

export interface Run<T> { id: number; name: string; at: number; state: "running" | "done" | "stopped"; error: Failure | null; data: T }
interface State<T> { list: Run<T>[]; current: number }
const KEEP = 8
/** アプリ全体で重ならない番号 */
let last = 0
export const nextId = () => ++last

export class Runs<T> extends Shared<State<T>> {
  constructor() { super({ list: [], current: 0 }) }
  private patch(id: number, p: Partial<Run<T>>) { this.set({ ...this.now, list: this.now.list.map((r) => (r.id === id ? { ...r, ...p } : r)) }) }
  /** apply は data を直に書き換えてよい。描き直しは 100ms に1回にまとめる */
  start<E>(name: string, cmd: string, spec: unknown, data: T, apply: (d: T, e: E) => void, at = Date.now()) {
    const id = nextId()
    const done = this.now.list.filter((r) => r.state !== "running").slice(0, KEEP - 1).map((r) => r.id)
    this.set({ current: id, list: [{ id, name, at, state: "running", error: null, data }, ...this.now.list.filter((r) => r.state === "running" || done.includes(r.id))] })
    let timer: ReturnType<typeof setTimeout> | undefined
    const flush = () => { clearTimeout(timer); timer = undefined; this.patch(id, { data: { ...data } }) }
    const finish = (error: Failure | null) => { flush(); const now = this.now.list.find((r) => r.id === id); this.patch(id, { state: now?.state === "stopped" || error ? "stopped" : "done", error }) }
    stream<E>(cmd, { run: id, spec }, (e) => { apply(data, e); timer ??= setTimeout(flush, 100) }).then(() => finish(null), (e) => finish(failure(e)))
    return id
  }
  stop(id: number) { this.patch(id, { state: "stopped" }); void call("run_stop", { run: id }) }
  select = (id: number) => this.set({ ...this.now, current: id })
}
export function useRuns<T>(runs: Runs<T>) {
  const { list, current } = useShared(runs)
  return { list, run: list.find((r) => r.id === current) as Run<T> | undefined }
}

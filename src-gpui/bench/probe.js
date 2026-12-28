const frame = () => new Promise((resolve) => {
  requestAnimationFrame(() => requestAnimationFrame(resolve))
})
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const heading = (title) => new Promise((resolve) => {
  const check = () => {
    if (document.querySelector("h1")?.textContent.trim() !== title) return
    observer.disconnect()
    resolve()
  }
  const observer = new MutationObserver(check)
  observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true })
  check()
})
const report = (stage, value) => fetch(`/measure/${stage}${location.search}`, {
  method: "POST",
  body: JSON.stringify(value),
})

await heading("管理台帳")
await document.fonts.ready
await frame()
await report("ready", performance.timeOrigin + performance.now())
const samples = []
for (let index = 0; index < 22; index++) {
  await delay(70)
  const ledger = index % 2 === 1
  const start = performance.now()
  location.hash = ledger ? "ledger" : "mac"
  await heading(ledger ? "管理台帳" : "MACアドレス検索")
  await frame()
  if (index >= 2) samples.push(performance.now() - start)
}
await report("switch", samples)

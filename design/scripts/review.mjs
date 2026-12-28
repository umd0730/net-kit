// AIによる画面の審査。画面を撮り、作ったAIとは別のAIが見た結果を記録し、古くなった記録を見つける
//   npm run review            審査が要る画面を撮り、審査の進め方を示す。画面を選ぶときは npm run review -- shots 画面のid
//   npm run review -- motion 画面のid 変えた動き   見た目に出ない動きを変えた画面を、審査に出す
//   npm run review:record     審査役が書いた回答を調べて記録する
//   npm run review:check      すべての画面に、今のコードに対する記録があるかを調べる
//   npm run review:accept -- 画面のid 理由   残った不適合を、人が認める
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { basename, dirname, join, relative } from "node:path"
import { capture, design, root, screens } from "./screens.mjs"

const LIMIT = 2 // 審査の回数。残った不適合は人が決める
const NEXT = 2 // 1画面に残す「次に直すこと」の件数
const work = join(design, ".review"), records = join(design, "review")
const read = (p) => readFileSync(p, "utf8").replaceAll("\r\n", "\n")
const json = (p) => (existsSync(p) ? JSON.parse(read(p)) : null)
const save = (p, v) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, `${JSON.stringify(v, null, 2)}\n`) }
const sha = (v) => createHash("sha256").update(v).digest("hex").slice(0, 16)
const rel = (p) => relative(root, p).replaceAll("\\", "/")
const recordOf = (id) => join(records, `${id}.json`)
const manifestOf = (id) => join(work, "shots", id, "manifest.json")
/** 審査に出すと決めて、まだ記録していない動き */
const motionOf = (id) => json(manifestOf(id))?.motion
const clearMotion = (id) => { const { motion, ...rest } = json(manifestOf(id)) ?? {}; if (motion) save(manifestOf(id), rest) }

/** 審査する項目。design/AUDIT_CHECKLIST.md の番号付きの項目を、そのまま使う */
const items = [...read(join(design, "AUDIT_CHECKLIST.md")).matchAll(/^\d+\. \*\*(.+?)\*\* (.+)$/gm)].map(([, name, text]) => ({ name, text }))

/* ---------- 画面とコードの対応 ---------- */
/** コメントは見た目と動きを変えないので、指紋に入れない */
const plain = (s) => s.replace(/(^|\s)\/\/.*$/gm, "$1").split("\n").map((l) => l.trimEnd()).filter(Boolean).join("\n")
const hash = (list) => sha(list.map((f) => `${basename(f)}\n${plain(read(f))}`).sort().join("\n"))
const targets = () => screens().map((s) => ({ id: s.id, name: s.name, own: hash(s.own), shared: hash(s.shared), files: s.own }))
const current = (t) => { const r = json(recordOf(t.id)); return r && r.own === t.own && r.shared === t.shared ? r : null }
const bad = (r) => r.items.filter((i) => i.verdict === "不適合")
const unsolved = (r) => !r.accepted && bad(r).length > 0
const same = (a, b) => Object.keys({ ...a, ...b }).every((name) => a[name] === b[name])

/** 記録の状態を1画面ずつ返す */
function judge(t) {
  const r = current(t)
  if (!r) return { ok: false, why: existsSync(recordOf(t.id)) ? "記録の後にコードが変わった" : "まだ審査していない" }
  if (motionOf(t.id)) return { ok: false, why: "変えた動きの審査を、まだ記録していない" }
  if (r.accepted) return { ok: true }
  if (bad(r).length) return { ok: false, human: r.round >= LIMIT, why: `不適合が${bad(r).length}件（${r.round}回目）\n${bad(r).map((i) => `      ${i.name}: ${i.note}（${i.evidence}）`).join("\n")}` }
  return { ok: true }
}

/* ---------- 撮影 ---------- */
async function shoot(list) {
  const images = Object.fromEntries(list.map((t) => [t.id, {}])), dirOf = (id) => join(work, "shots", id)
  for (const t of list) { rmSync(dirOf(t.id), { recursive: true, force: true }); mkdirSync(dirOf(t.id), { recursive: true }) }
  await capture(list.map((t) => t.id), (id, name, save) => { const path = join(dirOf(id), `${name}.png`); save(path); images[id][`${name}.png`] = sha(readFileSync(path)) })
  const problems = []
  for (const t of list) {
    const missing = ["明", "暗", "狭い"].filter((name) => !images[t.id][`${name}.png`])
    if (missing.length) problems.push(`${t.id}  撮れなかった場面: ${missing.join("、")}`)
    else save(join(dirOf(t.id), "manifest.json"), { own: t.own, shared: t.shared, images: images[t.id] })
  }
  return problems
}

const [command = "shots", ...args] = process.argv.slice(2)
if (!["shots", "motion", "record", "check", "accept"].includes(command)) { console.log(`NG  知らない命令: ${command}。画面を選んで撮るときは npm run review -- shots 画面のid`); process.exit(1) }
if (!items.length) { console.log("NG  design/AUDIT_CHECKLIST.md に審査の項目が見つからない"); process.exit(1) }

if (command === "shots" || command === "motion") {
  const all = targets(), motion = command === "motion" && args.slice(1).join(" ").trim()
  if (command === "motion" && (!motion || !all.some((t) => t.id === args[0]))) { console.log("使い方: npm run review -- motion 画面のid 変えた動き"); process.exit(1) }
  const chosen = motion ? [args[0]] : args
  const list = all.filter((t) => (chosen.length ? chosen.includes(t.id) : !current(t) || unsolved(current(t)) || motionOf(t.id)))
  if (!list.length) { console.log("審査が要る画面はない"); process.exit(0) }
  // 撮り直すと画像の一覧が作り直されるので、審査待ちの動きは先に控える
  const motions = Object.fromEntries(list.map((t) => [t.id, motion || motionOf(t.id)]))
  const problems = await shoot(list), rest = [], quiet = []
  for (const t of list) {
    const old = json(recordOf(t.id)), shot = json(manifestOf(t.id))
    if (!shot) continue
    // 画像が1画素も変わらなければ、コードが変わっていても前の審査を引き継ぐ
    if (!args.length && !motions[t.id] && old && !unsolved(old) && same(old.images, shot.images)) {
      save(recordOf(t.id), { ...old, own: t.own, shared: t.shared })
      if (old.own === t.own) console.log(`引き継ぎ  ${t.id}  見た目が変わっていない`)
      else quiet.push(t.id)
      continue
    }
    const names = Object.keys(shot.images), changed = names.filter((name) => old?.images[name] !== shot.images[name])
    // 変わった所も動きも前回の不適合もないのに選んだときは、全体を見る
    save(manifestOf(t.id), { ...shot, ...(motions[t.id] && { motion: motions[t.id] }), changed: changed.length || motions[t.id] || (old && unsolved(old)) ? changed : names })
    rest.push(t)
  }
  for (const p of problems) console.log(`NG  ${p}`)
  if (quiet.length) console.log(`
コードは変わったが、見た目は同じ: ${quiet.join(" ")}
   審査はしない。この中に動きを変えた画面があれば、npm run review -- motion <id> <変えた動き> で審査に出す`)
  if (!rest.length) process.exit(problems.length ? 1 : 0)
  console.log(`
審査が要る画面: ${rest.length}件
${rest.map((t) => `  ${t.id}（${t.name}）${motions[t.id] ? ` 動き「${motions[t.id]}」` : ""} 画像 design/.review/shots/${t.id}/  コード ${t.files.map(rel).join(" ")}`).join("\n")}

次にすること
1. 審査役（ui-reviewer）に、上の画面の id を渡す。作った側の説明や意図は渡さない。審査役は design/REVIEW.md に従う
   審査役を呼び出せないときは、新しい会話か別のAIに「design/REVIEW.md に従って審査して」と頼む
2. 審査役が design/.review/answers/<id>.json を書いたら、npm run review:record
3. 不適合があれば直し、npm run review からやり直す。${LIMIT}回目の審査で残ったものは、利用者に判断を求める`)
  process.exit(problems.length ? 1 : 0)
}

if (command === "record") {
  const dir = join(work, "answers"), all = targets()
  const answers = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : []
  if (!answers.length) { console.log("NG  design/.review/answers に回答がない"); process.exit(1) }
  let failures = 0
  for (const f of answers) {
    const id = f.slice(0, -5), t = all.find((x) => x.id === id), errors = []
    let a = null
    try { a = json(join(dir, f)) } catch { errors.push("JSONとして読めない") }
    const shot = json(manifestOf(id)), old = json(recordOf(id))
    if (!t) errors.push("審査する画面にない")
    else if (!shot) errors.push("画像がない。npm run review で撮る")
    else if (shot.own !== t.own || shot.shared !== t.shared) errors.push("撮影の後にコードが変わった。npm run review で撮り直す")
    if (a && shot && t) {
      if (!a.reviewer?.trim()) errors.push("reviewer（審査したAIの名前）がない")
      if (!a.items?.length) errors.push("items に、見た項目の判定がない")
      const notes = new Set()
      for (const { name } of items) {
        const i = a.items?.find((x) => x.name === name)
        // 前に適合か対象外だった項目は、変わった所に関わらなければ省ける
        if (!i) { const before = old?.items.find((x) => x.name === name); if (!before || before.verdict === "不適合") errors.push(`「${name}」がない`); continue }
        if (!["適合", "不適合", "対象外"].includes(i.verdict)) errors.push(`「${name}」の verdict は 適合、不適合、対象外 のどれか`)
        const note = (i.note ?? "").trim()
        if (note.length < 12) errors.push(`「${name}」の note に、何を見てそう判断したかを書く`)
        else if (notes.has(note)) errors.push(`「${name}」の note が、ほかの項目と同じ`)
        notes.add(note)
        // 根拠は、撮った画像か、実在するコードの行だけを認める
        const code = String(i.evidence ?? "").match(/^((?:src|core\/src|design)\/[^:]+):(\d+)$/)
        const real = shot.images[i.evidence] || (code && existsSync(join(root, code[1])) && read(join(root, code[1])).split("\n").length >= Number(code[2]))
        if (!real) errors.push(`「${name}」の evidence は、画像の名前（${Object.keys(shot.images).join("、")}）か、コードの場所（src/…:行）`)
      }
    }
    const next = a?.next ?? old?.next ?? []
    if (!Array.isArray(next) || next.some((n) => (n?.note ?? "").trim().length < 12)) errors.push("next（次に直すこと）は、note に場面と直し方を書いた一覧にする")
    else if (next.length > NEXT) errors.push(`next（次に直すこと）は${NEXT}件まで。困る度合いの大きいものを残す`)
    if (errors.length) { failures++; console.log(`NG  ${id}\n${errors.map((e) => `      ${e}`).join("\n")}`); continue }
    const again = old && unsolved(old)
    const picked = items.map(({ name }) => { const i = a.items.find((x) => x.name === name) ?? old.items.find((x) => x.name === name); return { name, verdict: i.verdict, evidence: i.evidence, note: i.note.trim() } })
    const r = { reviewer: a.reviewer.trim(), round: again ? old.round + 1 : 1, own: t.own, shared: t.shared, images: shot.images, items: picked, ...(next.length && { next: next.map((n) => ({ evidence: n.evidence, note: n.note.trim() })) }) }
    save(recordOf(id), r); clearMotion(id); rmSync(join(dir, f))
    console.log(`${bad(r).length ? "NG" : "ok"}  ${id}  ${r.round}回目  不適合${bad(r).length}件${bad(r).map((i) => `\n      ${i.name}: ${i.note}（${i.evidence}）`).join("")}`)
    for (const n of r.next ?? []) console.log(`      次に直すこと: ${n.note}（${n.evidence}）`)
    if (bad(r).length) failures++
  }
  process.exit(failures ? 1 : 0)
}

if (command === "check") {
  const all = targets(), results = all.map((t) => ({ t, ...judge(t) })), ng = results.filter((r) => !r.ok)
  for (const r of ng) console.log(`NG  ${r.t.id}  ${r.why}`)
  for (const f of existsSync(records) ? readdirSync(records) : []) if (!all.some((t) => `${t.id}.json` === f)) { ng.push({}); console.log(`NG  design/review/${f}  画面がなくなった記録。消す`) }
  for (const { t } of results) { const r = current(t); if (r?.accepted) console.log(`人が認めた不適合: ${t.id}  ${r.accepted}`) }
  const later = results.flatMap(({ t }) => (current(t)?.next ?? []).map((n) => `    ${t.id}  ${n.note}`))
  if (later.length) console.log(`次に直すこと: ${later.length}件\n${later.join("\n")}`)
  if (ng.length && ng.every((r) => r.human)) console.log(`${LIMIT}回目の審査でも残った。利用者に画像を見せ、直すか認めるかを決めてもらう。認めるときは npm run review:accept -- <id> <理由>`)
  else if (ng.length) console.log("npm run review を実行し、表示された手順で審査する")
  console.log(ng.length ? `\n審査: ${ng.length}件の不適合` : `審査: ${all.length}画面すべてに、今のコードに対する記録がある`)
  // 3 は「人の判断待ち」。完了時の検査は、これを差し戻さない
  process.exit(!ng.length ? 0 : ng.every((r) => r.human) ? 3 : 1)
}

if (command === "accept") {
  const [id, ...reason] = args, t = (targets()).find((x) => x.id === id)
  if (!t || !reason.length) { console.log("使い方: npm run review:accept -- 画面のid 理由"); process.exit(1) }
  const old = current(t) ?? { reviewer: "", round: 0, own: t.own, shared: t.shared, images: {}, items: [] }
  save(recordOf(id), { ...old, accepted: reason.join(" ") }); clearMotion(id)
  console.log(`認めた: ${id}`)
}

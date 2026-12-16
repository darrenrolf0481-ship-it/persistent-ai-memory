import { agentMemory, webStore } from "./memory.mjs"

export async function verify() {
  const results = []
  function check(pass, name) {
    if (!pass) throw new Error(name)
    results.push(name)
  }
  async function fails(fn, reason) {
    try { await fn() } catch (e) { return e.message.includes(reason) }
    return false
  }

  const data = new Map()
  const area = {getItem:k => data.get(k) ?? null, setItem:(k,v) => data.set(k,v)}
  const disk = webStore(area, null)
  let t = 100000
  const open = (id = "field") => agentMemory(disk, id, () => t)
  const note = (text, cues, keep = true) => ({text, cues, source:"log", keep})
  let m = open()
  await m.commit({rev:0, checkpoint:{task:"survey", next:"collect kit"},
    aliases:[["ferry","boat"]], observe:note("Atlas boards at noon",["atlas","ferry"])})
  await m.commit({rev:1, observe:note("Ferry lands by the pier",["ferry","pier"])})
  await m.commit({rev:2, observe:note("Locker holds the field kit",["pier","locker"])})
  await m.commit({rev:3, observe:note("Borrow pencil",[],false)})
  m = open()
  const a = await m.context("atlas")
  check(a.focus.length === 4 && a.checkpoint.next === "collect kit", "resume focus and task")
  check(a.episodes[0].id === 1 && a.episodes[2].path.join("/") === "atlas/ferry/pier",
    "two hops without shared words")
  check((await m.context("boat")).episodes.some(e => e.id === 2 && e.path.length === 1),
    "stored alias")
  check(!(await m.context("mars")).episodes.length, "unrelated cue")
  check((await open("other").context("atlas")).rev === 0, "scope isolation")
  const before = data.get("agent.memory/field")
  for (let i=0; i<15; i++) await m.context("pencil")
  check(data.get("agent.memory/field") === before, "passive retrieval leaves state intact")
  t += 1800000
  const b = await open().context("pencil")
  check(!b.focus.length && !b.episodes.length && b.longCount === 3, "expiry while offline")
  await m.commit({rev:b.rev,forget:2})
  check((await open().context("atlas")).episodes.length === 1, "delete learned bridge")
  check(await fails(() => m.commit({rev:4}), "Stale"), "stale checkpoint rejected")
  m = open("buffer")
  for (let i=0; i<8; i++) {
    await m.commit({rev:i, observe:note("sound " + i, [], false)})
  }
  const c = await m.context("sound",10)
  check(c.focus.length === 7 && c.episodes.every(e => e.id !== 1), "capacity and eviction")
  await m.commit({rev:8, rehearse:8})
  check(!(await m.context()).longCount, "spacing gate")
  t += 60000
  await m.commit({rev:9, rehearse:8})
  await m.commit({rev:10, observe:{text:"Deadline",source:"log",salience:0.9}})
  t += 3600000
  check((await open("buffer").context()).longCount === 2, "rehearsal and salience")

  m = open("knowledge")
  const claim = (source, value, confirmed = false) => ({
    text:"Preference from " + source, source, claim:["Mira","seat",value], confirmed})
  await m.commit({rev:0,observe:claim("A","aisle")})
  await m.commit({rev:1,observe:claim("A","aisle")})
  check(!(await m.context()).facts.length, "one source cannot corroborate itself")
  await m.commit({rev:2,observe:claim("B","Aisle")})
  t += 3600000
  const d = await open("knowledge").context("Mira")
  check(d.facts.length === 1 && d.facts[0].sources.length === 2 &&
    d.facts[0].evidence.length === 3 && d.longCount === 3, "semantic consolidation")
  await m.commit({rev:3,observe:claim("C","window")})
  await m.commit({rev:4,observe:claim("D","window")})
  const conflicts = (await m.context()).facts
  check(conflicts.length === 2 && conflicts.every(f => f.disputed), "flag conflicting facts")
  await m.commit({rev:5,observe:claim("user","middle",true)})
  const fixed = await open("knowledge").context("seat")
  check(fixed.facts.length === 1 && fixed.facts[0].claim[2] === "middle"
    && fixed.episodes.filter(e => e.retired).length === 5, "correction with history")
  await m.commit({rev:6,forget:6})
  check(!(await m.context()).facts.length, "no resurrection of superseded claims")

  const conflict = await Promise.allSettled([m.commit({rev:7,checkpoint:1}),
    m.commit({rev:7,checkpoint:2})])
  check(conflict.filter(r => r.status === "fulfilled").length === 1 &&
    (await m.context()).rev === 8, "single winner on concurrent commit")
  const broken = agentMemory({...disk,cas:() => {throw Error("out of space")}},
    "knowledge", () => t)
  check(await fails(() => broken.commit({rev:8, checkpoint:42, observe:claim("X","bad",true)}),
    "out of space") && (await m.context()).checkpoint !== 42 &&
    !(await m.context()).facts.length, "failed write preserves whole turn")
  check(await fails(() => m.commit({rev:8,aliases:[["x","x"]]}), "Aliases") &&
    (await m.context()).rev === 8, "reject malformed aliases")
  data.set("agent.memory/knowledge", '{"version":22}')
  check(await fails(() => m.context(), "Incompatible"), "refuse incompatible snapshot")
  return results
}

console.log(await verify())

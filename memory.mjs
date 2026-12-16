// memory.mjs • No dependencies. Use one scope per agent and user.
export function agentMemory(storage, scope, clock = Date.now) {
  const minute = 60000, ttl = 30 * minute, capacity = 7
  const requireValue = (ok, message = "Invalid memory data") => {
    if (!ok) throw new Error(message)
  }
  const label = (s, max = 120) => {
    requireValue(typeof s === "string" && s.trim() && s.length <= max)
    return s.trim()
  }
  const norm = s => s.normalize("NFKC").toLowerCase().trim().replace(/\s+/gu, " ")
  const tokens = s => norm(s).match(/[\p{L}\p{M}\p{N}]+/gu) || []
  const stop = new Set("a an and are as at be by did do does for from how i in is it my of on or our the to was we what when where which who with you".split(" "))
  const uniq = a => [...new Set(a)]
  requireValue(scope === label(scope), "Scope must be trimmed")
  const key = "agent.memory/" + scope
  const natural = n => Number.isSafeInteger(n) && n >= 0
  const triple = value => {
    requireValue(Array.isArray(value) && value.length === 3, "Expected a fact triple")
    return Array.from(value, s => label(s))
  }
  const slot = e => JSON.stringify(e.claim.slice(0, 2).map(norm))
  const groupBy = (items, keyOf) => {
    const groups = new Map()
    for (const item of items) {
      const k = keyOf(item)
      if (!groups.has(k)) groups.set(k, [])
      groups.get(k).push(item)
    }
    return groups
  }

  function validate(s) {
    requireValue(s?.version === 1 && s.scope === scope && natural(s.rev) &&
      natural(s.at) && Array.isArray(s.events) && Array.isArray(s.aliases) &&
      Object.hasOwn(s, "checkpoint"), "Incompatible snapshot")
    let prev = 0
    for (const e of s.events) {
      requireValue(natural(e.id) && e.id > prev && e.id <= s.rev &&
        natural(e.time) && natural(e.touched) && e.time <= e.touched &&
        e.touched <= s.at && natural(e.rehearsals) &&
        Number.isFinite(e.salience) && e.salience >= 0 && e.salience <= 1 &&
        [e.long, e.active, e.confirmed, e.retired].every(b => typeof b === "boolean") &&
        (e.long || e.active) && Array.isArray(e.cues) && e.cues.length <= 12)
      prev = e.id
      label(e.text, 8192)
      label(e.source)
      e.cues.forEach(c => label(c))
      if (e.claim !== null) triple(e.claim)
      requireValue((!e.confirmed || (e.claim && e.long)) && (!e.retired || e.claim))
    }
    const terms = new Set()
    for (const group of s.aliases) {
      requireValue(Array.isArray(group) && group.length >= 2)
      for (const word of group) {
        requireValue(tokens(label(word))[0] === norm(word) && !terms.has(norm(word)),
          "Aliases must be disjoint groups of single words")
        terms.add(norm(word))
      }
    }
  }

  // Inactive durable episodes survive. Expired temporary traces disappear.
  function prune(s, now) {
    const strength = e => (1 + e.salience) * 2 ** ((e.touched - now) / (5 * minute))
    const focus = s.events.filter(e => e.active && now - e.touched < ttl)
      .sort((a,b) => strength(b) - strength(a) || b.id - a.id).slice(0, capacity)
    const active = new Set(focus)
    for (const e of s.events) e.active = active.has(e)
    s.events = s.events.filter(e => e.active || e.long)
    return focus
  }

  async function read() {
    const raw = await storage.get(key)
    const s = raw === null ? {version:1, scope, rev:0, at:0, checkpoint:null,
      events:[], aliases:[]} : JSON.parse(raw)
    validate(s)
    const now = Math.max(clock(), s.at)
    requireValue(natural(now), "Invalid clock")
    const focus = prune(s, now)
    return {raw, s, now, focus}
  }

  // Support comes from observations with distinct source IDs, never retrievals.
  function resolve(s, consolidate) {
    const facts = []
    const claims = s.events.filter(e => e.claim && !e.retired)
    for (const group of groupBy(claims, slot).values()) {
      const candidates = []
      for (const evidence of groupBy(group, e => norm(e.claim[2])).values()) {
        const sources = uniq(evidence.map(e => e.source))
        const confirmed = evidence.some(e => e.confirmed)
        if (!confirmed && sources.length < 2) continue
        if (consolidate) for (const e of evidence) e.long = true
        candidates.push({claim:evidence.at(-1).claim, sources, confirmed,
          evidence:evidence.map(e => e.id)})
      }
      for (const fact of candidates) facts.push({...fact, disputed:candidates.length > 1})
    }
    return facts
  }

  // One compare-and-set commits a whole turn. Callers supply the revision they saw.
  async function commit(change) {
    const {s, raw, now} = await read()
    requireValue(change.rev === s.rev, "Stale revision")
    const allowed = ["rev","forget","rehearse","observe","checkpoint","aliases"]
    requireValue(Object.keys(change).every(k => allowed.includes(k)), "Unknown operation")
    s.rev++
    s.at = now
    if (Object.hasOwn(change, "aliases")) s.aliases = change.aliases
    if (Object.hasOwn(change, "checkpoint")) {
      // Reject values that JSON would silently discard or coerce.
      s.checkpoint = JSON.parse(JSON.stringify(change.checkpoint, (_, v) => {
        requireValue(!["function","undefined","symbol","bigint"].includes(typeof v) &&
          (typeof v !== "number" || Number.isFinite(v)), "Invalid checkpoint")
        return v
      }))
    }
    if (change.forget !== undefined) {
      requireValue(natural(change.forget) && change.forget > 0)
      s.events = s.events.filter(e => e.id !== change.forget)
    }
    if (change.rehearse !== undefined) {
      const e = s.events.find(e => e.id === change.rehearse)
      requireValue(e, "Trace unavailable")
      if (now - e.touched >= minute) {
        e.rehearsals++
        e.long = true
        e.touched = now
        e.active = true
      }
    }
    let id = null
    if (change.observe !== undefined) {
      const o = change.observe
      const salience = o.salience ?? 0.5
      const claim = o.claim === undefined ? null : triple(o.claim)
      const confirmed = o.confirmed ?? false
      requireValue(typeof confirmed === "boolean" && (!confirmed || claim) &&
        (o.keep === undefined || typeof o.keep === "boolean"))
      const e = {id:s.rev, text:label(o.text,8192), source:label(o.source),
        cues:uniq((o.cues ?? []).map(c => label(c))), claim, confirmed,
        retired:false, salience, time:now, touched:now, rehearsals:0,
        active:true, long:confirmed || salience >= 0.8 || o.keep === true}
      if (confirmed) {
        for (const old of s.events) {
          if (old.claim && slot(old) === slot(e) && norm(old.claim[2]) !== norm(claim[2])) {
            old.retired = true
          }
        }
      }
      id = e.id
      s.events.push(e)
    }
    validate(s)
    resolve(s, true)
    prune(s, now)
    const updated = JSON.stringify(s)
    validate(JSON.parse(updated))
    requireValue(await storage.cas(key, raw, updated), "Concurrent update")
    return {rev:s.rev, id, retained:s.events.some(e => e.id === id)}
  }

  // Rebuild the graph from surviving evidence. Deletion removes learned links too.
  function rank(s, query, now, limit) {
    const aliases = new Map()
    for (const group of s.aliases) {
      for (const w of group) aliases.set(norm(w), norm(group[0]))
    }
    const words = text => uniq(tokens(text).filter(t => !stop.has(t) || aliases.has(t))
      .map(t => aliases.get(t) ?? t))
    const seeds = words(query)
    const graph = new Map()
    const index = new Map()
    for (const e of s.events) {
      const text = words(e.text)
      const tags = words([...e.cues, ...(e.claim || [])].join(" "))
      const nodes = (tags.length ? tags : text).slice(0, 12)
      index.set(e.id, uniq([...text, ...tags]))
      if (e.retired) continue
      for (const a of nodes) {
        if (!graph.has(a)) graph.set(a, new Map())
        const row = graph.get(a)
        for (const b of nodes) {
          if (a !== b) row.set(b, (row.get(b) || 0) + 1 + Math.min(2,e.rehearsals))
        }
      }
    }

    // Keep the strongest path to each concept, with attenuation at every hop.
    const activation = new Map(seeds.map(w => [w,{power:1, path:[w]}]))
    let frontier = new Map(activation)
    for (let hop = 0; hop < 2; hop++) {
      const next = new Map()
      for (const [a, signal] of frontier) {
        const row = graph.get(a)
        if (!row) continue
        const total = [...row.values()].reduce((x,y) => x+y, 0)
        for (const [b, weight] of row) {
          const power = signal.power * 0.6 * weight / Math.sqrt(total * (weight+1))
          if (power <= (activation.get(b)?.power ?? 0)) continue
          const route = {power, path:[...signal.path,b]}
          activation.set(b, route)
          next.set(b, route)
        }
      }
      frontier = next
    }
    function match(terms) {
      const hits = terms.map(w => activation.get(w)).filter(Boolean)
        .sort((a,b) => b.power-a.power)
      if (!hits.length) return null
      const direct = hits.filter(h => h.power === 1).length
      return {path:hits[0].path, relevance:hits[0].power + 0.4 * direct / seeds.length}
    }
    const episodes = []
    for (const e of s.events) {
      const hit = match(index.get(e.id))
      if (!hit) continue
      const recency = 2 ** ((e.touched-now)/(10*minute))
      const score = hit.relevance * (1 + 0.15*e.salience + 0.15*recency +
        0.05*Math.min(3,e.rehearsals)) * (e.retired ? 0.25 : 1)
      episodes.push({...e, score, path:hit.path})
    }
    episodes.sort((a,b) => b.score-a.score || b.id-a.id)
    const facts = []
    for (const f of resolve(s, false)) {
      const hit = match(words(f.claim.join(" ")))
      if (hit || !query.trim()) facts.push({...f, score:hit?.relevance ?? 0,
        path:hit?.path ?? []})
    }
    facts.sort((a,b) => b.score-a.score || b.evidence.at(-1)-a.evidence.at(-1))
    return {episodes:episodes.slice(0,limit), facts:facts.slice(0,limit)}
  }

  async function context(query = "", limit = 6) {
    requireValue(typeof query === "string" && natural(limit) && limit <= 100)
    const {s, now, focus} = await read()
    return {rev:s.rev, checkpoint:s.checkpoint, focus,
      longCount:s.events.filter(e => e.long).length,
      ...rank(s, query, now, limit)}
  }
  return {context, commit}
}

// Web Storage adapter. Use a dedicated key space. Without Web Locks use one writer.
export function webStore(area, locks = globalThis.navigator?.locks) {
  return {
    get: key => area.getItem(key),
    cas(key, before, after) {
      const write = () => {
        if (area.getItem(key) !== before) return false
        area.setItem(key, after)
        return true
      }
      return locks ? locks.request(key, write) : write()
    }
  }
}

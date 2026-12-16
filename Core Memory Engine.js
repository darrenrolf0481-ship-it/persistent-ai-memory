// ... existing code ...
  async function read() {
    const raw = await storage.get(key)
    let s
    try {
      s = raw === null ? {version:1, scope, rev:0, at:0, checkpoint:null,
        events:[], aliases:[]} : JSON.parse(raw)
    } catch {
      throw new Error("Incompatible snapshot")
    }
    validate(s)
    const now = Math.max(clock(), s.at)
    requireValue(natural(now), "Invalid clock")
    const focus = prune(s, now)
    return {raw, s, now, focus}
  }
// ... existing code ...
    if (change.forget !== undefined) {
      const targets = Array.isArray(change.forget) ? change.forget : [change.forget]
      requireValue(targets.length > 0 && targets.every(id => natural(id) && id > 0))
      const drop = new Set(targets)
      s.events = s.events.filter(e => !drop.has(e.id))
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
    const ids = []
    if (change.observe !== undefined) {
      const items = Array.isArray(change.observe) ? change.observe : [change.observe]
      requireValue(items.length > 0)
      for (let idx = 0; idx < items.length; idx++) {
        if (idx > 0) s.rev++
        const o = items[idx]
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
        ids.push(e.id)
        s.events.push(e)
      }
    }
    validate(s)
    resolve(s, true)
    prune(s, now)
    const updated = JSON.stringify(s)
    validate(JSON.parse(updated))
    requireValue(await storage.cas(key, raw, updated), "Concurrent update")
    const retainedIds = ids.filter(id => s.events.some(e => e.id === id))
    return {
      rev: s.rev,
      id: ids.at(-1) ?? null,
      ids,
      retained: Array.isArray(change.observe) ? retainedIds.length === ids.length : retainedIds.length > 0,
      retainedIds
    }
  }

  // Rebuild the graph from surviving evidence. Deletion removes learned links too.
  function rank(s, query, now, limit) {
    const aliases = new Map()
    for (const group of s.aliases) {
      for (const w of group) aliases.set(norm(w), norm(group[0]))
    }
    const rawWords = text => tokens(text)
      .filter(t => !stop.has(t) || aliases.has(t))
      .map(t => aliases.get(t) ?? t)
    const words = text => uniq(rawWords(text))
    const topTerms = (text, max) => {
      const freq = new Map()
      for (const w of rawWords(text)) freq.set(w, (freq.get(w) || 0) + 1)
      return [...freq.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, max)
        .map(([w]) => w)
    }
    const seeds = words(query)
    const graph = new Map()
    const index = new Map()
    for (const e of s.events) {
      const text = words(e.text)
      const tags = words([...e.cues, ...(e.claim || [])].join(" "))
      const nodes = tags.length ? tags.slice(0, 12) : topTerms(e.text, 12)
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
// ... existing code ...
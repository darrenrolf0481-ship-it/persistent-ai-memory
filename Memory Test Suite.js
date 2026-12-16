// ... existing code ...
  data.set("agent.memory/knowledge", '{"version":22}')
  check(await fails(() => m.context(), "Incompatible"), "refuse incompatible snapshot")
  data.set("agent.memory/knowledge", '{corrupted-json')
  check(await fails(() => m.context(), "Incompatible"), "uniform error on corrupted json")

  m = open("batch-and-indexing")
  const batchRes = await m.commit({
    rev: 0,
    observe: [
      { text: "Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu beacon", source: "scan", keep: true },
      { text: "Beacon connects directly to lighthouse", source: "scan", keep: true }
    ]
  })
  check(batchRes.ids.length === 2 && batchRes.rev === 2, "batch observe advances revision monotonically")
  const bridge = await m.context("alpha")
  check(bridge.episodes.some(e => e.id === 2 && e.path.join("/") === "alpha/beacon/lighthouse"),
    "long text indexes tail entities into graph")
  await m.commit({ rev: 2, forget: [1, 2] })
  check((await m.context("alpha")).episodes.length === 0, "batch forget removes multiple episodes")
  return results
}

console.log(await verify())
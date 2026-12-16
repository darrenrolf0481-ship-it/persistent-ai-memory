# Persistent AI memory

A dependency-free JavaScript engine for agents that resume across sessions. It stores the agent’s task checkpoint, short-term observations and long-term episodes in one versioned snapshot. It rebuilds a network of associations and a set of supported facts from the surviving observations.

## Run locally

Open [index.html](./index.html) directly in a browser to try the standalone demo. It includes its own copy of the engine and tests and makes no network requests. The storage indicator shows whether the browser can save the demo between visits.

Run the 21 checks with Node.js 18 or newer from this directory.

```sh
node test.mjs
```

Tests use a simulated clock and an isolated in-memory store. A failed check throws an error. To inspect a saved state, load the JSON string in [sample.json](./sample.json) under `agent.memory/field` in an empty Web Storage area. Pass `() => 1800000000000` as the third argument to `agentMemory` to resume at capture time.

## Try a restart

Search for **Atlas**. The kit observation contains no mention of Atlas. The engine follows two learned links, from Atlas to ferry and from ferry to pier, to find it. Search for **cabinet** to see an alias retrieve locker records.

Choose **+30 minutes**, then **Restart agent**. The six active observations leave focus, five durable episodes remain, and the task still says to collect the kit. Reset and rehearse the weather reminder before advancing time to retain all six. Confirm locker 21 to see how a correction changes a fact while leaving the earlier reports available as history.

## Use it in an agent

The example below runs in a browser module with Web Storage. Give each agent and user a distinct scope. Use a new scope for this example.

```javascript
import {agentMemory, webStore} from "./memory.mjs"

const store = webStore(localStorage)
const memory = agentMemory(store, "guide/alex/trip-01")
const before = await memory.context("pickup")

if (before.rev === 0) {
  await memory.commit({
    rev: before.rev,
    checkpoint: {task:"Collect equipment", next:"Visit the pier"},
    observe: {
      text:"Alex confirmed pickup at North Pier.",
      source:"alex-message-001",
      cues:["pickup","pier"],
      claim:["Alex","pickup location","North Pier"],
      confirmed:true
    }
  })
}

const resumed = agentMemory(store, "guide/alex/trip-01")
const context = await resumed.context("pickup", 4)
const currentFacts = context.facts.filter(f => !f.disputed)
const history = context.episodes.filter(e => !e.retired)
console.log(context.checkpoint, currentFacts, history)
```

At each turn, read `context(cue, limit)` before planning. Supply the checkpoint, relevant facts and selected episodes as data to the model. Screen disputed facts and retired observations, including in `focus`. Preserve source IDs for inspection. Commit the next checkpoint and the observation together using the revision you read. On a stale or concurrent write, read again and reconsider the turn.

## Design decisions

**Working memory.** Seven places compete by salience and elapsed time. Activation is `(1 + salience) × 2^(−age / 5 minutes)`. At 30 minutes an item leaves focus regardless of strength. Reads filter expired traces immediately. The next commit removes expired temporary records from the stored snapshot.

**Consolidation.** An observation becomes durable when `keep` is true, salience reaches 0.8, a rehearsal occurs at least one minute after its last activation, or a fact it supports qualifies. To rehearse episode 3, commit `{rev, rehearse:3}`. Rehearsal strengthens its connections. Passive retrieval is read-only. These timings and thresholds are engineering choices inspired by selective attention, rehearsal and consolidation.

**Knowledge.** The application supplies one optional subject, relation and value triple per observation. Two distinct source IDs supporting the same triple, or one explicitly confirmed statement, qualify a fact. Use stable IDs for genuinely independent evidence. The engine cannot verify sources. It treats each subject and relation as single-valued. Competing qualified values are marked disputed until confirmation retires the alternatives. Aliases help retrieval. Use consistent canonical names when writing claims.

**Association.** Each observation links up to twelve distinct terms from cues and claims, falling back to text when both are absent. Repeated co-occurrence increases the link weight. Each hop discounts activation by 0.6 and normalizes by connection strength. Recall keeps the strongest path up to two hops away and weights episodes by recency, salience and rehearsal. The path is an explanation of retrieval. Use scores to compare matches within a query.

**Persistence.** The schema version, revision, observation history, active flags, timestamps, aliases and task checkpoint share one JSON value. Facts and links are reconstructed from the same evidence on every read. A custom adapter implements `get(key)` returning a string or `null`, and atomic `cas(key, before, after)` returning true only if the expected value was replaced durably. Both methods may return promises. The included browser adapter uses Web Locks when available. Otherwise use a single writer.

**Limits.** Use `commit({rev, forget:id})` to remove an episode and rebuild support without it. Checkpoints, copies and backups have their own lifetimes. The store holds plain text. Keep sensitive data out of the demo. This implementation scans the snapshot on recall and rewrites it on commit, making it suitable for modest personal histories. Durability depends on the backing store. Browser storage can be cleared. The demo reports when it can only hold state for the open session.

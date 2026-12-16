# Architecture Review: `memory.mjs`

Overall, `memory.mjs` is remarkably clean, deterministic, and idiomatic. Modeling working memory decay, spreading activation, and semantic corroboration without external dependencies or vector-database bloat makes it ideal for local-first and edge AI agents.

---

## 1. Architectural Strengths
* **Optimistic Concurrency (`rev` + `cas`):** Requiring callers to pass the revision they read (`change.rev === s.rev`) before executing a Compare-And-Swap prevents lost updates across concurrent agent turns.
* **Cognitive Plausibility:** Enforcing a 7-item working memory capacity, a 30-minute TTL with exponential decay, and a 1-minute spacing gate for rehearsal prevents trivial noise from polluting long-term memory.
* **Multi-Source Corroboration & Superseding:** Requiring distinct `source` IDs (or explicit `confirmed: true`) before promoting a triple to semantic memory prevents hallucination loops where an agent cites its own repeated outputs. Retiring contradicted claims rather than deleting them preserves auditability.
* **Passive Retrieval:** `context()` is strictly read-only (`storage.get`), ensuring that querying memory does not inadvertently mutate state or trigger write contention.

---

## 2. Subtle Edge Cases & Potential Improvements

### A. Disputed Claim Resurrection on `forget`
* **The Issue:** In `commit()`, when a `confirmed: true` observation arrives, conflicting claims have `old.retired = true`. In `test.mjs`, forgetting the confirmed claim leaves `old.retired === true`, preventing resurrection. However, if two *unconfirmed* multi-source claims dispute each other (`disputed: true`), and you `forget` all evidence for Claim A, Claim B silently becomes undisputed without logging a resolution event.
* **Recommendation:** Consider adding an explicit `retire` or `disputeResolution` operation to `commit()`, or allowing `forget` to accept an array of IDs so multi-evidence claims can be retracted atomically in a single revision.

### B. Full Snapshot Serialization Scaling
* **The Issue:** Every `commit()` serializes and validates the entire `s.events` array twice (`JSON.stringify(s)` and `validate(JSON.parse(updated))`). For a single-session agent with hundreds of events, this takes <1ms. Over months of continuous operation (10,000+ long-term episodes), `JSON.stringify` + full graph reconstruction on every `context()` call will become a latency bottleneck.
* **Recommendation:** Add a `compact` or `archive` threshold (e.g., summarizing or pruning low-salience, un-rehearsed long-term episodes older than $N$ days that aren't backing active semantic facts).

### C. Graph Hub Dilution in Spreading Activation
* **The Issue:** In `rank()`, every pair of nodes in an episode creates bidirectional edges (`nodes.length <= 12`). If a high-frequency entity (like the user's name or `"Atlas"`) appears in 50 episodes, its outgoing `total` weight grows large, which penalizes `weight / Math.sqrt(total * (weight + 1))`. While this naturally dampens hub noise (similar to IDF), if an episode has *no* `cues` or `claim`, `nodes` falls back to the first 12 non-stop words of `e.text`. Important entities at the end of a long paragraph (up to 8,192 chars) will be truncated out of the associative graph.
* **Recommendation:** When `tags` is empty, extract the top 12 *rarest* or *most frequent* tokens in `e.text` rather than slicing the first 12 tokens chronologically.

### D. Storage Adapter Error Handling
* **The Issue:** In `read()`, `JSON.parse(raw)` will throw a raw `SyntaxError` if storage is corrupted, whereas schema mismatches throw `"Incompatible snapshot"`. Wrapping `JSON.parse` in a `try/catch` that throws `"Incompatible snapshot"` makes error handling uniform for callers.

---

## 3. Suggested Next Extensions
1. **Persistence Adapters (`adapters.mjs`):** Implement `nodeFileStore` (using atomic write-rename + lockfile/queue for Node.js) and `indexedDbStore` (using readwrite transactions for native atomic CAS in browsers).
2. **Token-Frequency Node Selection:** Update `rank()` so long observations without explicit `cues` index their highest-signal terms rather than truncating after word 12.
3. **Batch `forget` & `observe`:** Allow `commit()` to accept multiple observations or deletions in one turn so multi-step tool outputs commit atomically.
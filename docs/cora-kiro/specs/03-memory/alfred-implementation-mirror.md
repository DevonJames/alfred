# Alfred memory system — implementation mirror spec (for CORA)

**Audience:** engineers building CORA who must know what Alfred’s code *actually does*.  
**Provenance:** Verified against the Alfred tree on the branch containing `packages/memory/src/oip-local/` as of the read date of this document.  
**Starting prose:** [`docs/memory-system-explained.md`](../../../memory-system-explained.md) is the thorough prose map (restored). It is accurate on storage/identity/reification and correctly marks temporal filtering as **partially implemented** (§5.5). [`docs/memory-system.md`](../../../memory-system.md) is the shorter companion. Where either softens Talk behaviour into PRD vocabulary (`before`/`after`/`during`, current-vs-historical preference, freshness TTL), this document states what the code actually does.

**Verification method:** Code reads + existing unit tests. Not a live DB replay of every CORA scenario. Anything not pinned by a test is marked.

---

## 1. Summary

Alfred’s durable personal memory is an **OIP-local package store** (filesystem JSON revisions) with a **rebuildable SQLite index** (records, FTS5, edges, temporal, reminders). Talk answers by:

1. Running `retrieveMemories` over the SQLite index (`packages/memory/src/oip-local/retrieval.ts`).
2. Loading only the **current** revision of each winning package from disk.
3. Injecting a short ranked list into the system prompt (`packages/core/src/prompt-assembler.ts`).

Two design choices define it:

1. **Packages are truth; indexes are disposable.** Deleting `indexes/` loses no memory; `rebuildIndexes()` / `syncMissingIndexes()` rebuild from packages (`provider.ts`, `sqlite-index.ts`).
2. **Assertions are reified nodes**, not labelled graph edges. An `Assertion` package has `subject` / `predicate` / `object` plus `drefs`. SQLite `edges` are harvested from any `dref`-like field via `collectDrefs` at index time. Useful traversal depth is therefore ≥ 2 hops (entity → assertion → other entity), same as CORA’s model.

**Not GraphRAG.** No community summaries. Embeddings exist for Semantic Map / Vector Explorer only; **Talk does not query them** (ADR-016 in `docs/DECISIONS.md`; `retrieval.ts` comment at L22).

**Dual providers (ADR-015):** Desktop / Graph / ingest always use `memory.oip-local`. Cascaded voice **defaults** to `memory.local` (JSONL) unless `ALFRED_MEMORY_PROVIDER_ID=memory.oip-local`. `remember_memory` / reminders still write OIP. Do not assume Talk reads the graph unless that env is set.

---

## 2. Data model

### 2.1 Record primitives

Zod envelope: `packages/memory/src/oip-local/schemas.ts`.

| `type` | Role | Typical `schema.@type` |
| --- | --- | --- |
| `Entity` | Person, org, place, product, thing | schema.org Person / Organization / Place / … |
| `Episode` | Something that happened | Event |
| `Assertion` | Reified fact | Statement (`subject`, `predicate`, `object`) |
| `Observation` | Note / user turn / extracted passage | CreativeWork |
| `Artifact` | Content-addressed bytes | MediaObject |

Stable id: `did:memory:` + ULID. Corrections **append** a new revision; `manifest.currentRevision` moves. Historical pin: `did:memory:<ulid>#sha256:<hex>`.

### 2.2 Temporal fields on the revision (bi-temporal *storage*)

From `MemoryRevisionSchema` (`schemas.ts` L52–65, L75–77):

| Field | Meaning in code / docs |
| --- | --- |
| `learnedAt` | When Alfred stored the fact |
| `validFrom` / `validUntil` | When the fact was/is true (nullable) |
| `validTimeStart` / `validTimeEnd` | Episode occurrence window |
| `supersedes` / `contradicts` / `reinforces` | Arrays of refs — **schema-only; conversational write path does not populate these** (unverified outside knowledge-ingest passthrough) |
| `alfred.supersededBy` | Soft-delete / merge target (passthrough on `AlfredMetaSchema`) |

### 2.3 SQLite index DDL (actual)

Created in `SqliteMemoryIndex.ensureSchema` (`sqlite-index.ts` L63–147):

```sql
CREATE TABLE IF NOT EXISTS records (
  id TEXT PRIMARY KEY,
  logical_id TEXT NOT NULL,
  current_revision TEXT NOT NULL,
  record_type TEXT NOT NULL,
  schema_type TEXT,
  name TEXT,
  owner_id TEXT,
  visibility TEXT,
  created_at TEXT,
  updated_at TEXT,
  learned_at TEXT,
  search_text TEXT
);

CREATE TABLE IF NOT EXISTS edges (
  source_id TEXT NOT NULL,
  predicate TEXT NOT NULL,
  target_id TEXT NOT NULL,
  source_revision TEXT,
  PRIMARY KEY (source_id, predicate, target_id, source_revision)
);

CREATE TABLE IF NOT EXISTS temporal (
  record_id TEXT PRIMARY KEY,
  valid_from TEXT,
  valid_until TEXT,
  learned_at TEXT,
  event_start TEXT,
  event_end TEXT
);

CREATE VIRTUAL TABLE records_fts USING fts5(
  record_id UNINDEXED,
  name,
  search_text,
  record_type UNINDEXED
);
```

There is **no** `superseded` boolean column. Supersession is carried as:

1. `alfred.supersededBy` on the revision JSON, and  
2. the literal token `__alfred_superseded__` stuffed into `search_text` at index time (`sqlite-index.ts` `buildSearchText` L697–699).

Graph UI hides nodes whose `search_text` contains that token or whose name is `[superseded]…` (`apps/desktop-client/src/lib/memory-graph.ts` L343–348). **FTS retrieval does not filter them out.**

### 2.4 Edge harvesting

At index time, `collectDrefs(current)` walks the revision and inserts `(source_id=assertionOrEntity, predicate, target_id)` rows. Assertion packages typically get `subject` and `object` edges pointing at the entity DIDs. Generic BFS (`GraphIndex.expand`, max 2 hops) walks these both directions.

---

## 3. Write path

### 3.1 Paths into the store

| Entry | Mechanism |
| --- | --- |
| Cascaded / Live `remember_memory` | Structured entities/assertions → `writeConversationalMemory` |
| `commitTurn` (user) | Always creates an `Observation` (“user turn”); may also run heuristic `extractConversationalMemory` → `writeConversationalMemory` |
| JSONL `memory.local` | `fact-extractor.ts` heuristics with stable `sourceId` overwrite (`fact:name`, `fact:job`, …) — **separate corpus** |
| Docs / PDF / photo / audio / X / knowledge export | Dedicated ingest modules → Entity / Episode / Observation / Artifact packages |

### 3.2 Conversational extraction → upsert

`extractConversationalMemory` (`conversation-memory.ts`) is **regex / heuristic**, not an LLM classifier. It emits `entities`, `assertions`, `notes`.

`writeConversationalMemory`:

1. Resolves self via `resolveSelfEntity` (`alfred.isSelf`) or creates/finds a Person.
2. `upsertNamedEntity`: exact name match preferred; for Person only, first-token prefix can map `"James"` → `"James Nosal"` (`conversation-memory.ts` L2180–2194). `schema.alternateName` is written when provided but **query-time entity matching does not use a dedicated alias table** — aliases only help if they appear in `search_text` / FTS.
3. `createAssertion` (`L1925–2018`):
   - Looks up existing Assertion by name `"${subject} ${predicate}"`.
   - Same subject+predicate+object → no-op (no duplicate).
   - For `worksAt` / `hasBirthDate` with different object → **in-place update** of the assertion (retarget), not supersession.
   - For other predicates with same subject+predicate name → **skip create** (old object kept).
   - Else create a new Assertion package.
4. Indexing: incremental `indexRevision` per create/update (full wipe-rebuild is no longer the hot path; see `provider.ts`).

**Automatic supersession of “same subject+predicate, new object” does not generally happen.** Multiple `worksAt` can coexist if assertion naming diverges. Soft-supersede (`alfred.supersededBy`) is used by merge / “This is Me” / Clean Index, not by every new conversational fact.

### 3.3 Self node

Durable flag: `alfred.isSelf === true` on the Person revision (`self-identity.ts`).  
Query path: `findSelfEntity` in `relationship-recall.ts` L68–95.

**Cold path:** scans up to 8000 Entity rows from SQLite, then `packages.readCurrent` per row until `isSelf` is found.  
**Warm path:** process-local `selfCache` Map keyed by `sqlite.rootDir` (added after the original O(n)-every-query critique). Still **not** an indexed SQL `WHERE is_self=1` column.

### 3.4 Bulk ingest

Knowledge export / docs folder / photo / audio ingest create many packages then rebuild or incremental-index. Clean Index (`dedupe-graph.ts`) merges same-name entities and sets `supersededBy` on losers. There is no separate “bulk without per-record cost” API beyond `reindex: false` batching then one rebuild/sync.

---

## 4. Retrieval

### 4.1 Pipeline (`retrieveMemories`)

File: `packages/memory/src/oip-local/retrieval.ts`.

Order of signals (scores fused with `Math.max` per id, then additive boosts):

| Step | Signal | Typical score contribution |
| --- | --- | --- |
| 1 | `relationshipRecallHits` | ~0.85–1.65 (uncapped until export) |
| 2 | FTS5 BM25 via `FtsIndex.search` | fused as `0.4 + score*0.4` where `score = 1/(1+max(0,rank))` |
| 3 | Capitalized name seeds (`findByName`) | 0.75 |
| 4 | Graph expand 2 hops from seeds | +0.15 per neighbor |
| 5 | Source / date-window boosts | +0.15–0.35 |
| 6 | Episodic wine-style boosts | various |

Cut to `limit` (cascade session default **5**, voice-session / `search_memory` often **8**). Load current revision; `relevance: Math.min(1, score)` for the API payload (`retrieval.ts` L210) — **ranking uses uncapped scores before this clamp**.

### 4.2 Relationship recall (self-seeded)

File: `relationship-recall.ts`.

Intent detection is a **regex ladder**, not data-driven vocabulary:

- Employer, supervisor/boss, spouse, birthday, contact, coworker∩place (`detectRelationshipIntents`).
- Also `seedSelf` if the query contains `\b(my|i|me|mine)\b`.

Hardcoded predicate sets: `worksAt`/`employedBy`/`hiredBy`, `workedAt`, `reportsTo`/`hasSupervisor`, `supervisorOf`/`manages`/`bossOf`, `livesIn`/`livesAt`, `worksWith`/`colleagueOf`, spouse predicates, `hasBirthDate`, contact predicates.

**If the relation is not in that ladder** (sibling, landlord, doctor, car): first-person queries still seed self and dump a **light** slice of self-linked assertions (`relationship-recall.ts` “light self-neighborhood” branch) — not a full typed walk. CORA’s critique here remains accurate.

**Named-person traversal (“who does Hannah report to”):** there is **no** dedicated “anchor any entity + walk supervisor predicates” path. Hannah can enter via capitalized name seed (0.75) + generic 2-hop expand (+0.15). That is weaker than CORA’s reverse-traversal leg from an arbitrary entity.

**Coworker ∩ place:** implemented and wired (`COWORKER_INTERSECT_RE` + `peopleLinkedTo` org/place sets, matching duplicate Person nodes by display name). See `relationship-recall.ts` L359+.

### 4.3 Lexical / BM25

`FtsIndex.search` (`fts-index.ts` L15–20):

```ts
score: 1 / (1 + Math.max(0, r.rank)),
```

SQLite FTS5 `bm25()` returns **smaller-is-better** values that are typically **≥ 0** (near 0 = strong match). Under that semantics, `Math.max(0, rank)` does **not** flatten all hits; `1/(1+rank)` preserves discrimination.

**Correction to CORA’s inherited critique #2:** If that critique assumed Lucene-style *negative* BM25 (more negative = better), it mischaracterizes FTS5. Alfred’s formula is coherent for FTS5. Still worth CORA’s `negate` approach if CORA’s engine returns negatives — do not copy Alfred blindly without measuring your engine’s sign convention.

No stemming configured on the FTS5 table (default tokenizer). Alternate names / authors are concatenated into `search_text` at index time when present on the schema (`buildSearchText`), so they can match FTS if stored — but there is no separate alias index.

### 4.4 Entity matching

`extractProperNames` + `findByName` (exact name preferred, else `search_text LIKE`). No dedicated alias resolution pass at query time. Role phrases (“my boss”) are handled by relationship recall, not entity matching.

### 4.5 Embeddings

| Item | Implementation |
| --- | --- |
| Model | `text-embedding-3-small` default (`embeddings/openai-embeddings.ts`) |
| When | Background / rebuild via `rebuild-embeddings.ts`, not on every Talk write |
| Store | `{oipRoot}/indexes/vectors/` via `FileVectorIndex` |
| Talk fusion | **None** — not consulted by `retrieveMemories` |
| Unavailable | Semantic Map features fail; Talk retrieval unaffected |

### 4.6 Fusion philosophy

Unnormalised and **intentionally priority-skewed**: a supervisor hit at ~1.55 outranks any lexical hit capped near ~0.8 after the `0.4+0.4*…` map. This is deliberate so “who is my boss” does not lose to prior user turns that literally contain the word “boss”. Side effect: relationship noise can dominate if junk supervisor entities exist.

---

## 5. Temporal (deep section)

### 5.1 How a query becomes “temporal” at all

**Mechanism:** regex in `parseLearnedAtWindow` (`packages/memory/src/x-ingest/intent.ts` L49–70), invoked from `retrieveMemories` (`retrieval.ts` L160–168).

```ts
export function parseLearnedAtWindow(
  text: string,
  now = new Date(),
): { start: Date; end: Date; field: "learnedAt" | "published" } | null {
  const field = /\b(posted|published|written|came out)\b/i.test(text)
    ? "published"
    : "learnedAt";
  const end = now;
  let start: Date | undefined;
  if (/\byesterday\b/i.test(text)) {
    start = new Date(now.getTime() - 36 * 3600_000);
  } else if (/\blast week\b|\bpast week\b|\bthis week\b/i.test(text)) {
    start = new Date(now.getTime() - 8 * 24 * 3600_000);
  } else if (/\blast month\b|\bpast month\b/i.test(text)) {
    start = new Date(now.getTime() - 32 * 24 * 3600_000);
  } else if (/\btoday\b/i.test(text)) {
    start = new Date(now.getTime() - 24 * 3600_000);
  }
  if (!start) return null;
  return { start, end, field };
}
```

There is **no** LLM temporal classifier, **no** “before/after \<named event\>” parser, and **no** graph lookup of an episode to use as an anchor.

`date-query.ts` is a separate subsystem for **calendar / birthday string matching** in the Graph UI (month names ↔ `08`, etc.). It is **not** the Talk temporal retrieval planner.

### 5.2 How the temporal anchor is resolved

**Plain answer: Alfred anchors relative windows on `now`. It does not resolve “the quality review” to a timestamp.**

For “what did I do before the quality review”:

1. `parseLearnedAtWindow` returns `null` (no yesterday/last week/…).
2. No special temporal leg runs.
3. The query falls through to FTS + name seeds + relationship recall (if any first-person / regex intent fires).
4. Whatever “quality review” Episode exists may appear only if lexical overlap or graph neighborhood happens to surface it — **not** as a comparison point for other facts’ timestamps.

This is the same class of limitation CORA currently has for named-event anchors. **Do not treat Alfred as having solved it.**

### 5.3 Temporal vocabulary actually implemented

| Phrase | Behaviour |
| --- | --- |
| `yesterday` | `start = now - 36h`, `end = now` |
| `last week` / `past week` / `this week` | `start = now - 8d` |
| `last month` / `past month` | `start = now - 32d` |
| `today` | `start = now - 24h` |
| contains `posted` / `published` / `written` / `came out` | compare against `temporal.valid_from` instead of `learned_at` |
| `before` / `after` / `since` / `until` + named event | **Unrecognized** — no temporal boost |
| absolute dates in Talk retrieve | **Not** parsed by `parseLearnedAtWindow` (Graph date search uses `date-query.ts` separately) |

When a window matches, retrieval **boosts** rows in range by `+0.35` (`retrieval.ts` L160–168). It does **not**:

- exclude rows outside the window,
- sort strictly by time,
- or switch to “as-of” semantics on assertion validity.

SQL used:

- `listByLearnedAtRange` → `temporal.learned_at` (`sqlite-index.ts` L524–535)
- `listByValidFromRange` → `temporal.valid_from` (`L538–549`)

`valid_until` / `event_start` / `event_end` are stored but **not queried** by this Talk path.

### 5.4 Bi-temporality: storage vs query

| Axis | Stored? | Used at Talk query time? |
| --- | --- | --- |
| Learned-time (`learnedAt` / `temporal.learned_at`) | Yes | Yes — relative window boost |
| Valid-time (`validFrom`/`validUntil`) | Yes on schema + temporal table | Only `valid_from` for “published”-flavoured phrasing; **`valid_until` unused in retrieve** |
| Event time (`validTimeStart`/`End`) | Yes for episodes | Indexed as `event_start`/`event_end`; **unused in retrieve** |

Conversational writes set `learnedAt` liberally; they generally **do not** close `validUntil` on the previous assertion when a new fact arrives.

### 5.5 Freshness / TTL

There is **no TTL daemon** that demotes live values to historical. A fact becomes “historical” only if:

- a writer sets `validUntil`, or  
- Clean Index / self-migration sets `alfred.supersededBy`, or  
- the assertion is retargeted in place (`worksAt` / `hasBirthDate` update).

`docs/memory-system.md` describes bi-temporal fields correctly as *storage*; it does not document a working freshness engine for Talk — because there isn’t one beyond relative boosts.

### 5.6 Supersession policy (settles CORA’s open decision)

| Mechanism | Automatic? | Behaviour |
| --- | --- | --- |
| Same assertion name + same object | Skip create | Dedup |
| `worksAt` / `hasBirthDate` + different object | In-place retarget | Old object replaced on that assertion row; no `supersededBy` |
| Other predicates + same subject+predicate name | Skip create | **Old object kept; new fact dropped** |
| Different assertion naming / STT variants | Create another | Duplicates / parallel facts |
| Clean Index / setSelfPerson | Soft-supersede | Sets `alfred.supersededBy`, prefixes / markers; losers hidden in Graph UI |

**Alfred does not infer “new assertion with same subject+predicate retires old via validUntil.”**  
For CORA: if you want safe multi-value (two phones, two employers), Alfred’s accidental multiplicity is a warning, not a model. Prefer explicit supersession or multi-valued predicates with a filterable `superseded` column — not a searchable FTS token.

### 5.7 Reachability of superseded / historical records

| Path | Superseded packages |
| --- | --- |
| Relationship recall edge walk | Skipped (`isSuperseded`) |
| FTS / generic retrieve | **Still retrievable** (token in `search_text` does not exclude) |
| Graph UI | Hidden via `__alfred_superseded__` / name prefix |
| Explicit historical question | No dedicated “include superseded” mode |

Old **revisions** of a non-superseded package remain on disk and are addressable by `#sha256:…`, but Talk always loads **current** head (`retrieval.ts` L188).

### 5.8 Tests that pin temporal behaviour

| File | What it pins |
| --- | --- |
| `packages/memory/src/x-ingest/intent.test.ts` | `parseLearnedAtWindow` field choice (learned vs published) for “last week” |
| `packages/memory/src/date-query.test.ts` | Calendar/birthday string expansion (Graph search, not Talk temporal planner) |
| `packages/memory/src/oip-local/relationship-recall.test.ts` | Employer / boss / intersection / contact formatting — **not** temporal windows |
| **Missing** | No test for “before \<event\>”, no test that `valid_until` filters current-fact answers, no test that superseded packages are excluded from FTS |

---

## 6. Prompt integration

`PromptAssembler.assemble` (`packages/core/src/prompt-assembler.ts` L134–145):

- If `retrievedMemory.length > 0`, append a system block:

  `Retrieved long-term memory (distinct from recent conversation context):`  
  then lines `[i] (id=…, source=…, provider=…, relevance=…) ${content}`.

- **No character budget / truncation** inside the assembler. Budget is enforced only by retrieve `limit` (5 or 8 items). When the list is long, nothing is “dropped first” beyond not being in the top-N.

- Persona markdown (`SOUL` / `IDENTITY` / `USER`) is always injected when present — separate from retrieved memory.

- GPT-Live also injects optional Talk Focus (`talk-focus.ts`) when the user opened Talk from a graph node — bypasses retrieve for that record.

Cascade session: `packages/core/src/session.ts` ~L336–340, `limit: 5`.  
Voice session / live tools: often `limit: 8`.

---

## 7. Known limitations and defects (Alfred’s own)

1. **Temporal planner is now-relative only.** Named-event anchoring does not exist. Highest priority CORA gap is **not** solved here.
2. **`valid_until` / event times unused in Talk retrieve.** Bi-temporal storage ≠ bi-temporal query.
3. **Supersession as FTS token + revision field**, not a filterable index column; superseded rows can still leak into lexical hits.
4. **Assertion dedup is name-based and inconsistent** across predicates; STT duplicates proliferate.
5. **Relationship vocabulary hardcoded**; non-ladder relations degrade to a weak self dump.
6. **Self resolution cold path still scans Entity list** (cached after first hit per process).
7. **Dual memory providers** can make Talk answer from JSONL while Graph shows OIP.
8. **Embeddings not on the answer path** — paraphrase-only questions without shared tokens fail unless relationship recall or name seeds rescue them.
9. **Incremental index vs full rebuild races** were a production incident (Smokey Bear): packages written, SQLite missing them. Mitigated by `indexRevision` / `syncMissingIndexes`, but cross-process desktop+voice on one DB remains delicate.
10. **`docs/memory-system.md` softens temporal reality** — treat § “learned/published window” as a boost, not as-of history.

---

## 8. Divergence table (CORA section 5)

| # | Topic | Alfred today | Changed since early critique? | Recommendation for CORA |
| --- | --- | --- | --- | --- |
| 1 | Supersession as searchable token | Still `__alfred_superseded__` in `search_text` + `alfred.supersededBy`; Graph filters; FTS does not | Partially (Graph hide) — **not fixed as a column** | **Keep CORA’s column + read filter.** Do not re-inherit the token. |
| 2 | BM25 `Math.max(0, rank)` | Present in `fts-index.ts`; coherent if FTS5 ranks are ≥0 smaller-is-better | Unchanged formula | **Do not copy without measuring your BM25 sign.** CORA’s negate is correct for negative engines; Alfred’s formula is fine for FTS5 positives. |
| 3 | Uncached O(n) self scan | Still scans up to 8000 Entities on cold miss; **warm path cached** in `selfCache` | **Partially fixed** (cache) | **Keep CORA’s indexed O(1) flag.** Cache is a band-aid. |
| 4 | Any entity anchors traversal | Only strong for self + regex intents; named entities get weak name+2hop | Relationship recall added for self roles | **Keep CORA’s any-entity reverse traversal.** Alfred is weaker here. |
| 5 | Relationship vocab in data | Still hardcoded sets + regex ladder | Expanded set (employer, boss, spouse, bday, contact, intersect) but still hardcoded | **Keep data-driven vocab.** Ladder is a known hack. |
| 6 | Unnormalised fusion | Relationship ~1.45–1.65 vs lexical ~0.4–0.8; deliberate priority | Intentional after boss failures | Keep a **priority tier** if you want role questions to win; prefer explicit tiers over accidental scale mismatch. |
| 7 | Multi-hop intersection | **Implemented and wired** (coworker ∩ place, name-collapsed dupes) | Added after Fred failures | Mirror the *idea*; CORA already has the function — wire it. |

---

## 9. Mirror checklist

Ordered by dependency. **Bold = do not mirror.**

1. **Canonical append-only packages + rebuildable SQLite** — mirror (CORA already aligned).
2. **Reified assertions + harvested edges** — mirror (CORA already aligned).
3. **Incremental index on write** (`indexRevision`) + repair (`syncMissingIndexes`) — mirror; avoid wipe-rebuild on every turn.
4. **Self flag as indexed column / O(1) lookup** — mirror CORA’s approach; **do not** rely on Alfred’s scan+cache alone.
5. **Relationship-aware retrieve for first-person roles** — mirror the *capability*; prefer data-driven predicates over Alfred’s regex ladder.
6. **Coworker ∩ place (and similar intersections)** — wire CORA’s existing function; Alfred’s implementation is a reference.
7. **Humanized assertion formatting + contact fields on Person lines** — mirror (`formatContent` pattern).
8. **FTS + entity name seeds + bounded BFS** — mirror; measure BM25 sign before copying score maps.
9. **Relative temporal window boost** — optional small win; **do not** treat as solving named-event temporality.
10. **Named-event temporal anchors** — **Alfred has nothing to mirror.** Design this in CORA (resolve event → timestamp → compare other facts’ valid/learned times). This is greenfield.
11. **Supersession column + filter** — keep CORA’s design; **do not** mirror `__alfred_superseded__` as the primary mechanism.
12. **Automatic same-subject+predicate retirement** — Alfred does **not** do this safely; if CORA adds it, gate with explicit multi-value rules (phones, employers).
13. **Embeddings in Talk fusion** — Alfred deliberately deferred this; add only if paraphrase failures justify it.
14. **Prompt injection of top-N with relevance** — mirror; add a real budget if CORA moves to confidence thresholds.
15. **Dual-provider split** — **do not mirror**; one active store for talk+graph.

### Tests worth porting as properties

- Relationship: employer / supervisor / intersection / contact on Person schema (`relationship-recall.test.ts`).
- Conversational upsert / birthday spoken forms (`conversation-memory.test.ts`).
- Incremental index without full rebuild (`oip-local.test.ts`).
- **Do not** expect Alfred tests to pin “before the quality review.”

---

## Appendix A — What `docs/memory-system.md` got right vs wrong

| Claim in `docs/memory-system.md` | Verdict |
| --- | --- |
| Graph + lexical hybrid; embeddings not on Talk path | **Correct** (verified) |
| Assertions reified; 2-hop expand | **Correct** |
| Relationship walk for employer/boss/birthday/contact | **Correct** (code) |
| Learned/published window in retrieve | **Partially correct** — boost only; now-relative vocabulary only |
| Bi-temporal fields on records | **Stored yes; query largely no** |
| Voice defaults may not be OIP | **Correct** (ADR-015) |

## Appendix B — File map (behavioural claims)

| Concern | Path |
| --- | --- |
| Retrieve fusion | `packages/memory/src/oip-local/retrieval.ts` |
| Relationship / self / intersection | `packages/memory/src/oip-local/relationship-recall.ts` |
| FTS score map | `packages/memory/src/oip-local/indexes/fts-index.ts` |
| DDL + temporal SQL + search_text | `packages/memory/src/oip-local/indexes/sqlite-index.ts` |
| Temporal window regex | `packages/memory/src/x-ingest/intent.ts` |
| Date string expansion (UI) | `packages/memory/src/date-query.ts` |
| Write / assertion dedup | `packages/memory/src/conversation-memory.ts` |
| Self identity | `packages/memory/src/self-identity.ts` |
| Prompt injection | `packages/core/src/prompt-assembler.ts` |
| Record schema | `packages/memory/src/oip-local/schemas.ts` |
| JSONL facts | `packages/memory/src/fact-extractor.ts`, `local-provider.ts` |
| Embeddings | `packages/memory/src/embeddings/` |
| Graph hide superseded | `apps/desktop-client/src/lib/memory-graph.ts` |
| Prose overview | `docs/memory-system.md` |
| Dual provider / embeddings ADRs | `docs/DECISIONS.md` ADR-015, ADR-016 |

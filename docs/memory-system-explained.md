# Alfred Memory: How It Is Meant to Work

A design-of-record description of the memory and retrieval architecture shared by **Alfred** (private, personal) and **HYPATIA** (public, distributed).

**This document describes the intended system, not the current build.** Where implementation diverges, sections carry a status marker and [§10](#10-implementation-status) collects the gaps. Read the body as the target; read §10 for what exists today.

**Sources:** [ALFRED-MEMORY-prd.md](./ALFRED-MEMORY-prd.md) · [DLOA draft v06](https://alexandria.io/documents/dloa-draft-v06) · `packages/memory`

| Marker | Meaning |
| --- | --- |
| ✅ | Implemented and in the live path |
| ⚠️ | Partially implemented, or built but not wired into retrieval |
| ❌ | Specified, not built |

---

## 1. Scope, and the relationship to HYPATIA

Alfred and HYPATIA are the private and public halves of one retrieval architecture. The DLOA draft puts the split plainly:

> Public Alexandria remembers the world; Alfred Remembers remembers the user.

They are not merely analogous — the DLOA document cites Alfred as HYPATIA's prior validation:

> …already validated in a smaller private graph-memory system. [That implementation] combines a typed knowledge graph with lexical retrieval and sends a short ranked set of records to the model. It can follow DREF edges in both directions and retrieve an object even when the object's name does not appear in the question.

So the design intent is a single retrieval system with two corpora and two trust models. Alfred's corpus is a person's life, held locally, default-private. HYPATIA's is signed public records distributed across archival providers. The record model, the `dref` relationship model, the retrieval legs, and the answer-construction rules are meant to be the same.

The architecture's central claim, stated in DLOA and echoed in the PRD, is that vector similarity alone is insufficient:

> This differs from simple vector RAG. Semantic similarity is useful for finding related text. A graph is useful for following explicit relationships that may not share similar language.

Both halves of that sentence matter. The design is **graph-grounded hybrid retrieval** — a graph that follows explicit relations, *and* vector similarity that finds related language, *and* lexical search that finds exact strings, fused into one ranked set. Dropping any leg loses a query class the others cannot reach.

---

## 2. The layering rule

One principle governs everything:

> Filesystem memory packages are the durable source of truth. SQLite/FTS, vector, temporal, geospatial, and graph stores are **rebuildable indexes**.

DLOA states the same rule for the public corpus:

> Search databases remain derived data. A node can build full-text indexes, graph-edge indexes, temporal indexes, geospatial indexes, semantic vectors, or application-specific structures. These structures can be reconstructed from the signed record corpus.

Two tiers, therefore:

| Tier | Location | Role |
| --- | --- | --- |
| **Canonical** | `{root}/memory/packages/{logicalId}/` | Immutable JSON revisions. Authoritative. |
| **Derived** | `{root}/indexes/` | SQLite (records, edges, temporal, FTS5), vectors, projections. Deletable. |

✅ Implemented and consistently enforced. `{root}` defaults to `./data/memory-oip/{profileId}` ([paths.ts:7](../packages/memory/src/oip-local/paths.ts#L7)), overridable via `ALFRED_MEMORY_OIP_PATH`.

The consequence worth stating explicitly: **the retrieval layer can be rewritten, re-weighted, or replaced without risking the memory.** Every gap in this document is recoverable by rebuilding an index. That is why the ordering in §10 is safe to defer.

---

## 3. How a memory is stored

### 3.1 Five record types

Everything is one of five types ([schemas.ts:3-9](../packages/memory/src/oip-local/schemas.ts#L3-L9)):

- **`Entity`** — a person, place, organization, product, concept, or collection.
- **`Episode`** — something that happened.
- **`Assertion`** — a subject–predicate–object fact. The edge-bearing type.
- **`Observation`** — a raw captured utterance or extract, retained for provenance.
- **`Artifact`** — a content-addressed blob (photo, PDF, audio) plus metadata.

DLOA adds public-corpus types that Alfred does not mint locally — Source Records, Analysis Records, Web Capture Records, Media Objects — but they map onto the same five primitives, and the distinction resurfaces in answer construction ([§8.2](#82-evidence-classes)).

### 3.2 Package layout

Each *logical* memory is a directory, not a row:

```text
memory/packages/01K3S8YB7Q9M6R4Z2N0E1A5C8P/
  manifest.json          { id, type, currentRevision, createdAt, updatedAt }
  revisions/
    sha256-3f7a....json  immutable revision body
    sha256-91bc....json  later revision
  README.md              human-readable label
  artifact-refs.json
```

Artifacts live in a sharded, deduplicated content-addressed store — `artifacts/sha256/{ab}/{cd}/sha256-<hex><ext>`. [`putBytes`](../packages/memory/src/oip-local/artifact-store.ts#L36) skips the write if the hash already exists, so the same photo attached to ten memories is stored once.

The whole store exports as a `.alfred-memory.zip` bundle ([bundle.ts](../packages/memory/src/oip-local/bundle.ts)) containing `bundle.json`, `storage-format.json`, packages, and artifacts. Indexes are deliberately excluded — *"Indexes are never included (rebuild after merge)"* — the layering rule enforced at the portability boundary.

✅ Implemented. Note the hash algorithm is **sha256**; the PRD's directory example says `blake3`. The code is self-consistent, the doc is stale.

### 3.3 Identity is split two ways

The backbone of the temporal model ([ids.ts](../packages/memory/src/oip-local/ids.ts)):

- **Logical ID** — a ULID, stable forever. `did:memory:01K3S8YB...` means *"the current authoritative revision of this continuing thing."*
- **Revision hash** — `sha256:3f7a...`, identifies bytes. `did:memory:01K3S8YB...#sha256:3f7a...` means *"this exact historical version."*

The PRD is firm on which to use by default: logical IDs, because "content hashes identify bytes, not the continuing semantic thing." Revision-pinned refs are reserved for provenance and audit — proving an assertion was derived from an exact historical version.

Writes are append-only. [`appendRevision`](../packages/memory/src/oip-local/package-store.ts#L123) writes a new revision file whose `previousRevision` points at its parent, then re-points `manifest.currentRevision`. Revision files are never overwritten; an identical-content rewrite is detected by hash collision and returned as a no-op.

✅ Implemented.

### 3.4 Hashing is canonicalized

Hashes are computed over [canonical JSON](../packages/memory/src/oip-local/canonical-json.ts): keys sorted lexicographically, arrays order-preserved, known timestamp keys normalized through `Date.toISOString()`, and the `revision` field replaced with `""` so a record can contain its own hash without circularity. Files are then written pretty-printed — the hash is over the canonical form, not the bytes on disk.

[`verifyStore`](../packages/memory/src/oip-local/integrity.ts#L23) re-canonicalizes to detect tampering, broken revision chains, and artifact hash mismatches.

✅ Implemented.

### 3.5 Record body

A revision carries ([schemas.ts:39-83](../packages/memory/src/oip-local/schemas.ts#L39-L83)):

- **Identity**: `id`, `type`, `revision`, `previousRevision`
- **Semantics**: `schemaType` (a schema.org IRI), `schema` (the JSON-LD payload), plus flattened convenience fields `name`, `text`, `subject`, `predicate`, `object`
- **Bi-temporal**: `validFrom` / `validUntil` (when the fact was *true*) and `learnedAt` (when Alfred *found out*) — two independent axes
- **Provenance**: `source`, `sourceType`, `speaker`, `extractionMethod`, `model`, `sourceRevision`, `confidence`
- **Alfred metadata**: `entityClass`, `confidence` (0–1), `confidenceLabel`, `visibility` (`private`/`shared`/`public`), `assertionType` (`explicit`/`inferred`/`extracted`)
- **Relationships**: `drefs`, plus typed fields `supersedes`, `contradicts`, `reinforces`

Both `schema` and `alfred` are zod `.passthrough()`, so extraction can attach fields without a migration.

Deliberately **not** on the record: embeddings, salience, decay. Embeddings live outside the record in a derived index ([§5.8](#58-vector-similarity)); importance is a derived interpretation, not stored state.

✅ Implemented.

### 3.6 Signatures and timestamp anchoring

❌ Not built. HYPATIA's corpus is signed, and providers "store records, verify their signatures and Bitcoin commitments, and make them available to other nodes." Records carry Bitcoin proof inspectable through the DLOA interface.

Alfred has content addressing and integrity verification but no signatures and no anchoring. Privately this is tolerable — the filesystem is the trust boundary. It becomes load-bearing the moment a record crosses into the public corpus, because publication is what makes "who asserted this, and when could they have known it" externally checkable rather than locally assumed.

---

## 4. How relationships are defined

### 4.1 Relationships live in records, never in paths

The PRD is explicit (§12): a path like `people/sarah/events/christmas/wine` would wrongly give a graph-shaped memory a single filesystem parent. Directory structure groups and shards; **all semantics live in `dref` references inside records**.

A `dref` is a string field whose value is a `did:memory:` URI. Any such field, anywhere in a record, is an edge.

### 4.2 Edges are harvested, not declared

[`collectDrefs`](../packages/memory/src/oip-local/dref.ts#L95) walks a revision and emits `{predicate, target}` pairs from:

1. **Typed fields**, where the field name becomes the predicate: `subject`, `object`, `location`, `speaker`, `sourceArtifact`, `participants`, `supersedes`, `contradicts`, `reinforces`
2. **The open `drefs` map**, where each key becomes the predicate — arbitrary relations like `isPartOf`, `relatedTo`, `about`
3. **`provenance.source`**, as predicate `provenance.source`

Arrays fan out into multiple edges. Non-DID values are skipped, so a field can hold either a literal or a reference.

The index rebuild replays this into a SQLite adjacency table ([sqlite-index.ts:89-95](../packages/memory/src/oip-local/indexes/sqlite-index.ts#L89-L95)):

```sql
CREATE TABLE edges (
  source_id TEXT NOT NULL,
  predicate TEXT NOT NULL,
  target_id TEXT NOT NULL,
  source_revision TEXT,
  PRIMARY KEY (source_id, predicate, target_id, source_revision)
);
CREATE INDEX idx_edges_source ON edges(source_id);
CREATE INDEX idx_edges_target ON edges(target_id);
CREATE INDEX idx_edges_pred  ON edges(predicate);
```

`source_revision` in the primary key means the adjacency list is versioned: an edge asserted by revision A is a distinct row from the same edge asserted by revision B. Edge *targets*, by contrast, are stored with the `#revision` fragment stripped, so a revision-pinned `dref` still lands on the logical node during traversal.

Indexes on both `source_id` and `target_id` are what make [§4.4](#44-forward-and-reverse-traversal) cheap in both directions.

✅ Implemented. All DDL is inline `CREATE TABLE IF NOT EXISTS` against `node:sqlite` — no ORM, no migration directory. That follows from the layering rule: a schema change is not a migration, it is `rm` the DB and replay the packages.

### 4.3 Facts are reified

The single most important structural choice, and the easiest to miss.

A fact is **not** a direct edge from person to employer. It is an `Assertion` *node* with `predicate: "worksAt"`, pointing at both ends:

```text
          ┌──── subject ────> [Entity: James]
[Assertion: worksAt]
          └──── object  ────> [Entity: USPTO]
```

"James works at USPTO" costs three nodes and two edges. The predicate in the `edges` table is literally `"subject"` or `"object"`; the *semantic* predicate (`worksAt`) lives on the Assertion record.

The payoff is that every fact is independently addressable, and therefore independently timestamped, confidence-scored, sourced, superseded, contradicted, and corroborated. You can say "this claim came from a voice note on March 3rd, confidence 0.6, contradicted by a document on April 1st, and reinforced by two independent sources" — which a plain labeled edge cannot express. That capability is the entire reason the architecture rejects vector-only RAG, and it is the precondition for the ranking signals in [§7.2](#72-ranking-signals).

The cost is indirection. Reading "who does James report to" requires fetching edges into James, filtering to `subject`/`object`, loading each Assertion from disk, and reading its real predicate — which is what [`listLinkedAssertions`](../packages/memory/src/oip-local/relationship-recall.ts#L126) does. It also means **2 hops is the minimum useful traversal depth**: hop 1 reaches the Assertion, hop 2 reaches the thing it is about.

✅ Implemented.

### 4.4 Forward and reverse traversal

Both directions are first-class. DLOA states the principle:

> The published DREF is directional, but a complete index can query the relationship in both directions. The Article knows which Video it references. The index can also determine every Article, Event, or Person record that references the Video. **Incoming references therefore become useful data rather than hidden side effects.**

Two mechanisms:

- **Forward** — `edgesFrom(id)`: what does this record point at?
- **Reverse** — `edgesTo(id)`: what points at this record?

[`GraphIndex.neighbors`](../packages/memory/src/oip-local/indexes/graph-index.ts#L15) unions both, making generic expansion undirected. Relationship recall uses `edgesTo` specifically, because finding the assertions *about* an entity is a reverse-traversal problem.

✅ Traversal in both directions is implemented. ⚠️ The *second* half of DLOA's claim is not: in-degree as an importance signal is computed for visualization and never used in ranking ([§7.2](#72-ranking-signals)).

### 4.5 Where edges come from

**(a) Extraction at ingest.** Documents, photos, X/YouTube captures, audio notes, and conversation turns pass through an LLM extraction contract returning `entities`, `episodes`, `observations`, `assertions`, `relationships`, `temporalReferences`, and `memoryImportance` ([extraction-contract.ts](../packages/memory/src/oip-local/extraction-contract.ts)). The guard comment states the rule: *"Freeform model prose must never become canonical memory directly."*

**(b) Structural edges at ingest.** Folder and album membership becomes `isPartOf`; extracts point back to sources via `sourceArtifact` and `derivedFrom`.

**(c) A batched link-discovery pass.** [`discoverMemoryLinks`](../packages/memory/src/link-discovery.ts#L696) exists because memories ingested months apart never meet each other.

It does not compare every pair. It builds a catalog of up to 400 high-level nodes — one line of `catalogId | kind | name | summary` each, excluding Observation bodies, ranked so collections and people/places/orgs come first. One LLM call over that catalog returns:

- **Links** — pairwise, restricted to `relatedTo`, `about`, `locatedAt`, `sameTopic`
- **Groups** — proposed *concept hub* nodes ("USPTO", "Rock Hoppers", "AI") that don't yet exist as records, with members to attach

Proposals are then vetoed in code, not trusted:

- Already-connected pairs are dropped. [`connectedPairs`](../packages/memory/src/link-discovery.ts#L428) recognizes pairs joined *through* a reified Assertion by matching `subject` and `object` edges sharing an Assertion ID, so it won't duplicate an existing semantic link.
- Pairs sharing a collection parent are dropped.
- Hubs are rejected if generic (`me`, `work`, `life`, `stuff`), named after an existing Person, or an existing album/folder being hijacked.
- Groups with fewer than 2 attachable members are dropped.
- Hard caps: 40 links, 8 groups, 12 members per group.

Accepted links become `Assertion` records with `assertionType: "inferred"` and `confidence: 0.7`; hubs become `Collection` entities with `entityClass: "concept"` and `confidence: 0.75`. Everything carries `provenance.sourceType: "link_discovery"`, keeping inferred structure distinguishable from stated fact.

✅ Implemented. The trust boundary here — LLM proposes, deterministic code vetoes, output is capped and provenance-tagged — is the pattern the rest of the system should follow.

### 4.6 Supersession, contradiction, and reinforcement

Facts are never edited in place. Three typed relations express how a new record relates to existing belief, and all three become graph edges via `collectDrefs`:

| Relation | Meaning | Retrieval obligation |
| --- | --- | --- |
| `supersedes` | This replaces that. The old record gets `alfred.supersededBy`. | Superseded records must be excluded from current-fact queries, and reachable for historical ones. |
| `contradicts` | This conflicts with that; neither is retracted. | Must be queryable — "what records contradict this account?" |
| `reinforces` | This independently corroborates that. | Must raise confidence, weighted by source independence. |

Supersession is what makes the bi-temporal model answerable: "where does Sarah live" and "where was Sarah living in 2024" hit different revisions of one logical chain.

⚠️ Stored correctly and materialized as edges, but under-exploited at retrieval: supersession is not filtered on the main path ([§10.2](#102-correctness-defects)), and contradiction and reinforcement have no query path at all ([§7.2](#72-ranking-signals)).

---

## 5. The nine retrieval legs

DLOA specifies graph-grounded hybrid retrieval as nine legs that "combine several retrieval methods instead of relying only on vector similarity," producing a ranked, bounded context for the model. Each leg answers a query class the others cannot.

| # | Leg | Answers | Status |
| --- | --- | --- | --- |
| 1 | Lexical full-text | exact words, names, numbers, identifiers | ✅ |
| 2 | Entity matching | known names, aliases | ✅ |
| 3 | Forward DREF traversal | what this points at | ✅ |
| 4 | Reverse DREF traversal | what points at this | ✅ |
| 5 | Temporal filtering | when it was true, when it was learned | ⚠️ |
| 6 | Geographic filtering | where it happened | ❌ |
| 7 | Provenance filtering | where the belief came from | ⚠️ |
| 8 | Vector similarity | paraphrase, conceptual nearness | ⚠️ |
| 9 | Source files and media | the artifact behind the claim | ✅ |

Current entry point: [`retrieveMemories`](../packages/memory/src/oip-local/retrieval.ts#L26), called by `provider.retrieve` under an exclusive lock, default `limit` 8.

### 5.1 Lexical full-text

SQLite FTS5 with BM25 over a `search_text` blob. Finds exact strings — part numbers, filter sizes, email addresses, proper nouns — which no amount of semantic similarity reliably retrieves.

The blob is aggressively enriched at index time ([`buildSearchText`](../packages/memory/src/oip-local/indexes/sqlite-index.ts#L620)): names, alternate names, authors, the Assertion predicate and object, record and schema types, and provenance synonyms — `sourceType: "x_com"` also indexes `x.com`, `twitter`, `X`; `photo_upload` also indexes `photo`, `image`, `ocr`. Dates expand into spelled-out forms (`august 6`, `august 6th`) so voice queries match.

This enrichment is doing deliberate work: it recovers part of what vector similarity would otherwise provide, which is why the system degrades gracefully with leg 8 missing rather than failing outright.

✅ Implemented. Two limits worth knowing: the virtual table declares no tokenizer, so default `unicode61` applies — no stemming, so `works` and `working` are distinct tokens. And the BM25 score is currently discarded by a sign error ([§10.2](#102-correctness-defects)).

### 5.2 Entity matching

Capitalized phrases and all-caps tokens are lifted from the query ([`extractProperNames`](../packages/memory/src/oip-local/retrieval.ts#L340), minus a question-word stoplist) and matched against record names — exact `LOWER(name)` match first, then `search_text LIKE`.

Entity matches serve double duty: they score directly, and they become **graph seeds** for legs 3 and 4.

✅ Implemented. Alias matching reads `schema.alternateName` into the FTS blob, so it works lexically rather than through a dedicated alias table.

### 5.3 Forward DREF traversal

From a seed, follow outbound edges: this Episode's `participants`, this Assertion's `object`, this record's `sourceArtifact`.

[`GraphIndex.expand`](../packages/memory/src/oip-local/indexes/graph-index.ts#L24) is breadth-first with `maxHops` defaulting to 2 — which, given reification, is a 1-hop *semantic* walk.

Intended behavior the design calls for and the code does not yet do: **hop-distance decay** (a 2-hop neighbor is weaker evidence than a 1-hop one), **predicate weighting** (`worksAt` is stronger evidence than `provenance.source`), configurable depth up to 4 hops, and a fan-out cap so high-degree nodes don't flood the candidate set.

⚠️ Traversal works; the weighting does not. Every node within 2 hops receives a flat `+0.15` regardless of distance or edge type, depth is hardcoded, and there is no fan-out bound.

### 5.4 Reverse DREF traversal

The leg that makes the system work on questions that name nothing findable. From an anchor, follow *inbound* edges to discover what references it.

This is how "who's my boss?" resolves: the query contains no searchable entity, so lexical and entity matching return nothing useful. Reverse traversal from the self node reaches the assertions *about* the user. DLOA names this capability directly — retrieving "an object even when the object's name does not appear in the question."

Treated in full in [§6](#6-relationship-recall), since Alfred's implementation is the validated differentiator.

✅ Implemented. ⚠️ In-degree as an importance signal is not ([§7.2](#72-ranking-signals)).

### 5.5 Temporal filtering

The bi-temporal model surfaces here as two distinct query axes:

- **Valid time** — when was this true? "Where was Sarah living in 2024?"
- **Knowledge time** — when did Alfred learn it? "What did I find out last week?"

The PRD (§27) specifies the full vocabulary: `current`, `historical`, `before`, `after`, `during`, `around`, `last`, `first`, `most recent`. Default behavior for an unqualified question is to prefer the currently-valid assertion; explicit historical framing triggers temporal intersection against the revision chain.

**Freshness and observation caching.** DLOA extends temporal handling to short-lived values:

> If a HYPATIA node has just retrieved a time-sensitive price or weather value, another request within the appropriate freshness interval can use the signed observation instead of repeating the external request.

And the part that matters for a memory system:

> The same short-lived cache item later becomes a historical record. A value that was useful for only several minutes as current information can remain useful years later as a record of what several sources reported at that time.

So an Observation carries a freshness interval. Inside it, the record answers "what is it now"; outside it, the record answers "what was reported then" — and is never discarded for being stale. This is cache and archive as one mechanism, which the bi-temporal model already supports structurally.

⚠️ Partially implemented. `validFrom`/`validUntil`/`learned_at` are indexed in a `temporal` table, and `parseLearnedAtWindow` handles coarse windows (`yesterday` → now−36h, `last week` → now−8d, `last month` → now−32d) with a +0.35 boost. Missing: `before`/`after`/`during`/`around`, current-vs-historical preference logic, and freshness intervals entirely — there is no TTL and no "is this still current" check.

### 5.6 Geographic filtering

DLOA lists **geospatial indexes** as a first-class derived structure and geographic filtering as a retrieval leg. The query class is "what happened near here" — bounding box, radius, or containment.

For a personal memory system this is not a niche feature. "What did I do when I was in Denver", "which restaurant was near the convention center", "what's the filter size for the bedroom" are all partly spatial, and the last one shows the subtlety: *places form a containment hierarchy* (bedroom ⊂ house ⊂ city), so filtering needs to traverse place nesting, not just compare coordinates.

The intended design: `Place` entities carry coordinates in their schema.org payload (`geo`, `latitude`/`longitude`, `address`), a derived geospatial index supports radius and bbox queries, and `Place`-to-`Place` containment is an ordinary `dref` edge so spatial traversal reuses the graph.

❌ Not built. No geospatial index exists, no coordinates are extracted or indexed, and no spatial query path exists. `Place` entities and the `location` dref exist, so a place today is a named node — reachable by name or by graph hop, but not by proximity. The containment half is closest to free, since it is just an `isPartOf` edge between Places.

### 5.7 Provenance filtering

DLOA lists provenance filtering as a retrieval leg, distinct from provenance *display*. The query class is a constraint on where a belief came from: "only things from documents, not conversation", "only what I was told in person", "only records derived from this PDF".

This matters because source type correlates strongly with reliability. A fact extracted from a signed document and a fact inferred from a half-heard voice note deserve different treatment, and the user may want to exclude a whole class outright.

The intended design: `provenance.sourceType`, `extractionMethod`, `speaker`, and `assertionType` are indexed as structured columns, filterable as predicates on the candidate set before scoring.

⚠️ Partially implemented, and the shortfall is a category error rather than a missing feature. Provenance is stored richly, but at retrieval it is approximated by **fuzzy text boosts**: source types are written into `search_text` as synonyms, and intent regexes add +0.25 to +0.3 when a query smells like it concerns X, YouTube, docs, uploads, or audio notes. That biases ranking; it cannot express exclusion. "Don't use anything from conversation" is currently unsayable — and relatedly, conversation turns are not filtered out of results at all except at the HTTP layer.

### 5.8 Vector similarity

DLOA lists this leg as **"optional vector similarity"**, and the qualifier is a deliberate architectural statement rather than hedging. The reasoning is given directly:

> Semantic similarity is useful for finding related text. A graph is useful for following explicit relationships that may not share similar language.

Two different jobs. The graph resolves *reference* — this record is about that person, regardless of wording. Vectors resolve *paraphrase* — this text means roughly that, regardless of shared tokens. Neither substitutes for the other, and the system is designed so that losing vectors costs a query class rather than breaking retrieval. That is why it is optional: **load-bearing for one job, not foundational to the architecture.**

#### What it uniquely retrieves

The query class belongs to vectors alone: questions where the user's words overlap the stored record **not at all**.

> "What was the name of that medicine Matty took last winter?"

Lexical fails — the record says "amoxicillin", the query says "medicine". Entity matching fails on `Matty` only if the name was never stored. Graph traversal fails unless `Matty` is already an anchor with an assertion about medication. But an embedding of "medicine Matty took" sits near an embedding of "Matty was prescribed amoxicillin for an ear infection" because the *meaning* is adjacent.

Other examples in the same class: "that restaurant Mike recommended" (the record says "we should try Osteria"), "what did the repair guy say needed replacing" (the record says "compressor is failing"), "didn't somebody recommend a hotel near the convention center". Conceptual nearness without token overlap.

#### How it is meant to work in retrieval

1. **At index time** — embed each record and store the vector in a derived index, keyed to the record's revision so staleness is detectable.
2. **At query time** — embed the query text with the same model.
3. **Search** — cosine similarity against the corpus, take top-k.
4. **Fuse** — contribute `semanticScore` into the fusion layer ([§7.1](#71-candidate-fusion)) alongside the other legs' scores. It is one signal among several, explicitly *not* assumed dominant — the PRD says so outright: "Do not assume semantic similarity is always the dominant signal."
5. **Seed the graph** — high-similarity hits should also become traversal seeds for legs 3 and 4, which is where the hybrid earns its name. A vector hit locates a semantically-near record; graph expansion from it then reaches the explicitly-related records that share no language with the query at all. Vectors find the doorway, the graph walks the house.

Step 5 is the part that distinguishes this from vector RAG with extra steps. In a conventional system the vector hit *is* the answer set. Here it is an entry point into a typed graph, and the records that ultimately answer the question may be two hops away with zero lexical or semantic overlap with the query.

#### What exists

The machinery is built and the quality is fine:

- `text-embedding-3-small` via OpenAI, configurable through `OPENAI_EMBEDDING_MODEL` ([openai-embeddings.ts](../packages/memory/src/embeddings/openai-embeddings.ts)). Batched up to 2048, inputs truncated at 30,000 chars.
- Embed text is `name` + `search_text` — the *same* enriched blob FTS uses, so the two lexical/semantic legs see consistent text.
- [`FileVectorIndex`](../packages/memory/src/oip-local/indexes/file-vector-index.ts) stores `{id, revision, textHash, embedding[]}` as JSONL under `indexes/vectors/`, with `manifest.json` (provider, model, dimensions, recordCount, builtAt) and a cached `projection.json`.
- `textHash` makes re-embedding incremental — only changed text is re-sent.
- Dimensionality is never hardcoded; it is derived from `vectors[0].length` and recorded in the manifest, so swapping models needs no code change.
- `search()` is exact brute-force cosine with a zero-norm guard. At personal-memory scale (~5K records ≈ 1 minute, ~$0.02 to build) this is correct and ANN would be premature. ANN becomes necessary somewhere in the 10⁵–10⁶ range.
- Projection (MDS over cosine, PCA, directional PCA) plus neighborhood-retention metrics power the Semantic Map in Graph (beta), with explicit disclaimers so a tight-looking 2D cloud isn't mistaken for the real 1536-dimensional neighborhood.

⚠️ **Built, but not wired into retrieval.** Three confirmations: `OipLocalMemoryProvider` defaults `vectors` to `new NoopVectorIndex()` whose `search()` returns `[]`; `retrieval.ts` imports no vector code at all; and `FileVectorIndex` is constructed only in the Graph (beta) visualization route. The provider's capability list honestly omits `vector_retrieval`.

So today the embedding index is an *introspection* tool — it shows you the shape of the corpus — rather than a retrieval leg. Wiring it in is the smallest change with the largest reach in this document, but it should follow the fusion rework ([§7.1](#71-candidate-fusion)), because adding a fifth signal to the current additive ladder means re-tuning every constant by hand.

One consequence of leaving it unwired is worth stating plainly: **every query whose words don't overlap the stored record currently fails**, and it fails silently — the model receives a plausible-looking but wrong candidate set and answers from it.

### 5.9 Source files and media

Retrieval must be able to reach the artifact behind a claim, not just the extracted text. Structured extraction can be wrong, so the PRD requires a provenance path from any fact back to its source "whenever practical."

DLOA generalizes this with transport-independent media identity:

> A Media Object can point to one or more copies on BitTorrent, IPFS, Arweave, HTTP, or another transport. A new transport can be added later without changing the identity of the object.

Content addressing is what makes that work — identity is the hash, location is a lookup.

✅ Implemented locally. Artifacts are sha256-addressed, sharded, deduplicated, integrity-checked, and reachable from records via `sourceArtifact` edges; the desktop UI serves playback and document views. ❌ Multi-transport resolution does not exist — an artifact is a local file path. Since identity is already a hash, adding transports is additive rather than a migration.

---

## 6. Relationship recall

[`relationship-recall.ts`](../packages/memory/src/oip-local/relationship-recall.ts) is Alfred's implementation of anchored reverse traversal, and the specific behavior DLOA cites as validation. Its header states the problem:

> …so voice answers don't depend on the utterance literally containing a person's name.

"Who's my boss?" gives lexical search nothing to match. So the system traverses from a known anchor instead of searching for one.

### 6.1 Self as the anchor

[`findSelfEntity`](../packages/memory/src/oip-local/relationship-recall.ts#L61) locates the Entity flagged `alfred.isSelf === true`, skipping superseded records. Every first-person question hangs off that node.

Generalizing this is the obvious extension: *any* strongly-established entity should be able to serve as an anchor, not just the self node. "Who does Sarah report to" should anchor on Sarah the same way.

### 6.2 Intent detection

Seven intents ([`detectRelationshipIntents`](../packages/memory/src/oip-local/relationship-recall.ts#L80)): `employer`, `supervisor`, `spouse`, `birthday`, `contact`, `coworkerIntersection`, and a catch-all `seedSelf` firing on any first-person pronoun. If `seedSelf` is false the module returns immediately at no cost.

### 6.3 Predicate vocabulary with explicit direction

Because extraction produces inconsistent predicate strings, each relation is a *set*, and direction is explicit:

```ts
PRESENT_EMPLOYMENT  = { worksAt, employedBy, hiredBy }
PAST_EMPLOYMENT     = { workedAt, formerlyWorkedAt }
SUPERVISOR_OUT      = { reportsTo, hasSupervisor }      // self is subject
SUPERVISOR_IN       = { supervisorOf, manages, bossOf }  // self is object
HOME_PREDICATES     = { livesIn, livesAt, homeIs, residesIn }
COWORKER_PREDICATES = { worksWith, colleagueOf, teammateOf }
CONTACT_PREDICATES  = { hasEmail, hasPhone, hasTelephone, email, telephone, phoneNumber }
```

The `SUPERVISOR_OUT` / `SUPERVISOR_IN` split is correct handling of the reified graph: "A reportsTo B" and "B manages A" are the same fact with subject and object swapped, so the filter checks predicate *and* the anchor's role.

### 6.4 The traversal primitive

[`listLinkedAssertions(entityDid)`](../packages/memory/src/oip-local/relationship-recall.ts#L126) is the reification-aware inverse lookup:

1. `edgesTo(entityDid)` — every edge pointing at this entity
2. keep only `predicate === "subject" || "object"` — edges originating from Assertions
3. load each Assertion's current revision; skip non-Assertions and superseded
4. the *other* end is `rev.object` if we arrived via `subject`, else `rev.subject`
5. return `{predicate, otherId, otherName, otherType, role, learnedAt, updatedAt}`

This yields a clean relational view of one node's neighborhood with the real predicate restored — the inverse of reification, performed on demand.

### 6.5 Candidate triage

Extraction over voice transcripts produces noisy near-duplicates, so each relation has a bespoke scorer. [`rankEmployment`](../packages/memory/src/oip-local/relationship-recall.ts#L191):

```text
+100  present-tense employment predicate
 +20  past-tense employment predicate
 +30  object is an Organization
 -40  object is a Person (wrong type for an employer)
 +25  name looks institutional (ALLCAPS, or Inc|LLC|Corp|Office|Agency)
 -80  name looks like transcript filler ("guy named", "someone named")
 -60  junk person label
  +n  recency, capped at 40
```

[`rankSupervisor`](../packages/memory/src/oip-local/relationship-recall.ts#L218) prefers multi-token proper names, records carrying contact fields (+35, as a proxy for canonical-rather-than-STT-typo), and *earlier* learned edges, to resist same-day correction spam.

These scorers are honest triage against messy data, but they are also where entity resolution is being done implicitly. The principled fix is upstream: better entity resolution at ingest (PRD §17) would make most of this unnecessary.

### 6.6 Multi-hop intersection

`coworkerIntersection` is the genuinely multi-hop case — "the coworker who lives in my building":

1. From self, collect employment objects (orgs) and `HOME_PREDICATES` objects (places)
2. Also resolve orgs/places by proper-noun hints from the query, so it works when the self-edge is missing
3. [`peopleLinkedTo`](../packages/memory/src/oip-local/relationship-recall.ts#L548) walks *back* from each org and each place to all Person nodes asserted against them
4. Intersect the two sets, scoring `both 1.55 / place 1.5 / coworker 1.2 / org-only 1.05`
5. Fall back to lowercased display-name matching, and boost duplicate Person nodes for the same human together

That is a 4-hop traversal through two reified assertions, and the clearest demonstration that the graph leg is load-bearing rather than decorative.

✅ Implemented. ⚠️ Narrow — the vocabulary covers six relations and nothing else. A sibling, landlord, doctor, or car falls through to a generic dump of the first 12 self-linked assertions. The PRD (§22) envisions a query-interpretation layer producing a structured query plan; replacing the regex ladder with one cheap structured-extraction call, and moving the predicate vocabulary into data rather than `const` sets, is the path to generality. ⚠️ `findSelfEntity` is also an uncached O(n) disk scan ([§10.2](#102-correctness-defects)).

---

## 7. Fusion, signals, and reranking

### 7.1 Candidate fusion

Each leg returns candidates with its own score on its own scale. A fusion layer combines them.

The specified approach (PRD §28) is **weighted reciprocal-rank fusion** with configurable weights — chosen over a learned ranking model because RRF needs no training data and is robust to incomparable score scales. Ranks fuse cleanly where raw scores do not: a BM25 score of 12.4 and a cosine similarity of 0.81 have no common unit, but "3rd place in lexical" and "1st place in semantic" do.

The requirement that matters most: **weights must be configurable, and no signal may be assumed dominant.**

⚠️ What exists is a single `Map<recordId, number>` and a `bump(id, score)` helper keeping the maximum, with most call sites emulating accumulation by reading first — `bump(id, (scores.get(id) ?? 0) + 0.3)`. Scores are unnormalized and share one implicit scale: relationship recall reaches 1.65, lexical pins at 0.8, graph nodes land near 0.35. In practice **any relationship-recall hit outranks every lexical hit, always.**

That is probably the intended priority for "who's my boss," but it is encoded as magic-number collisions rather than policy, it is order-dependent, and it cannot absorb a new signal without hand-retuning. Adding legs 6–8 to this structure is what makes the rework a prerequisite rather than a cleanup.

### 7.2 Ranking signals

PRD §28 names ten signals. DLOA adds trust and corroboration signals specific to a corpus with many sources. Together:

| Signal | Source | Status |
| --- | --- | --- |
| `lexicalScore` | BM25 | ⚠️ computed, then discarded ([§10.2](#102-correctness-defects)) |
| `semanticScore` | cosine | ❌ leg not wired |
| `graphScore` | traversal distance, edge type | ⚠️ flat +0.15, no decay or weighting |
| `structuredScore` | typed field match | ⚠️ ad-hoc substring boosts |
| `temporalScore` | valid-time intersection | ⚠️ coarse window boost only |
| `recencyScore` | knowledge-time decay | ⚠️ only inside relationship triage |
| `confidenceScore` | `alfred.confidence` | ❌ stored on every record, never read |
| `personalRelevanceScore` | `memoryImportance` | ❌ extracted at ingest, never read |
| `noveltyScore` | new vs. repeated information | ❌ |
| `publicTrustScore` | source reputation | ❌ |
| **corroboration** | independent `reinforces` edges | ❌ |
| **contradiction** | `contradicts` edges | ❌ |
| **in-degree** | incoming references | ❌ |

The last three come from DLOA and deserve detail, because the data model already supports all of them.

**Corroboration, weighted by independence.** DLOA:

> If several independent providers report similar values while one provider repeatedly produces large deviations, an application can detect that pattern without deleting the outlier.

The outlier is never deleted — it is down-weighted, and the original observation stays available so another application can use a different model. That is the same discipline as supersession: nothing is destroyed, interpretation is derived.

The crucial constraint is what counts as independent:

> Ten nodes that all query the same upstream service are not ten independent sources. HYPATIA should distinguish **source diversity** from **observer diversity**.

Three voice notes where the user repeats the same half-remembered thing are one source observed three times, not three corroborations. Alfred has `reinforces` edges and full provenance chains — enough to compute this — but computes nothing.

**Contradiction as a query.** DLOA wants "What records contradict this account?" and "records that provide contradictory context" as first-class retrieval. Alfred's `contradicts` field already materializes as a graph edge via `collectDrefs`; nothing queries it. Surfacing contradictions is arguably *more* valuable privately than publicly — a personal assistant that silently picks one of two conflicting beliefs is worse than one that says "you've told me two different things about this."

**In-degree as importance.** DLOA is explicit that this is PageRank-shaped, citing the 1998 paper, and equally explicit about the limits:

> Popularity is evidence of usefulness, not truth.

Reward and ranking mechanisms "should consider publisher independence, circular reference patterns, repeated self-reference, age, and the importance of referring records." Alfred computes node `degree` for the graph visualization and never uses it in ranking — though note that concept hubs from link discovery would immediately become the highest in-degree nodes, so naive in-degree weighting would promote inferred structure over stated fact. The independence caveats are not optional.

**Source reputation over time.** Reputation is "calculated from long-term behavior" and remains a derived interpretation, with originals retained. Alfred assigns `confidence` once at extraction and never revises it by track record — so a source that has been reliable for two years and one that is habitually garbled are treated identically.

### 7.3 Reranking

After fusion, a reranker evaluates the top candidates against the original question. PRD §29 specifies its inputs — query, candidate record, **relationship path**, temporal metadata, provenance, retrieval scores — and its preferences: records that directly answer the question, have strong relational relevance, satisfy temporal constraints, have authoritative provenance, and have high confidence.

❌ Not implemented. Note the dependency: reranking wants the *relationship path* as an input, and the graph walk currently computes `paths` and then discards them ([§8.3](#83-citation-trails)). Preserving paths is a prerequisite for both reranking and explainability.

---

## 8. Answer construction

### 8.1 Bounded context

DLOA states the requirement in one line: the system "ranks relevant records and gives a **bounded context** to the language model."

Bounded means measured in tokens, not items. Records vary enormously — an Assertion renders as one line, an OCR extract from a scanned document can run thousands of tokens — so an item count is not a bound.

The intended behavior: a token budget, per-item truncation that preserves the identifying head of each record, and graceful degradation that drops the lowest-ranked items rather than truncating mid-record.

⚠️ Not implemented in the main path. `PromptAssembler` has no token counting, no character cap, and no truncation — only item counts (`limit: 5` for text turns, `limit: 8` for voice, 20 recent conversation turns). The sole enforcement anywhere is on the realtime path, which clips at 1800 characters because GPT-Live rejects larger appends — a provider constraint, not a design decision.

Formatting is already good: [`formatContent`](../packages/memory/src/oip-local/retrieval.ts#L220) undoes reification for the model's benefit, rendering an Assertion as a readable sentence with DIDs resolved back to display names, plus a metadata suffix:

```text
James worksAt USPTO [learned=2026-03-02, source=audio_note]
Person: James Nosal — email j@…; phone …; birthday 1974-06-02
```

### 8.2 Evidence classes

DLOA requires the model to distinguish what *kind* of thing each piece of evidence is:

> HYPATIA should distinguish evidence classes when it answers. A response can rely on: (1) Source Records; (2) Analysis or Assertion Records; (3) Observation Records; (4) Web Capture Records; (5) model knowledge that did not come from OIP.

Class 5 is the important one. The model must mark where its answer stops being grounded in the corpus and starts being its own prior knowledge — the difference between "you told me your filter is 20x25x1" and "20x25x1 is a common furnace filter size."

The governing principle:

> Transparency means preserving the information path. It does not mean claiming that the model is infallible.

Alfred's private equivalents map cleanly: Artifact → Source Record; Assertion → Analysis/Assertion; Observation → Observation; and the `assertionType` field (`explicit`/`inferred`/`extracted`) already distinguishes what the user stated from what was inferred.

⚠️ The data exists; the prompt discards the distinction. Retrieved items are injected as one flat block — `[1] (id=…, source=…, provider=…, relevance=0.8) …` — with nothing telling the model that item 1 is a raw utterance, item 2 an inferred link at 0.7 confidence, and item 3 a signed document. Closing this is mostly prompt-formatting work over fields already on every record, which makes it the cheapest high-value item in this document.

### 8.3 Citation trails

DLOA:

> The user should be able to move from an answer to the records that support it, from a record to the original source where available, and from the record to its publication and provenance information.

Three hops: answer → record → source → provenance. The public interface additionally offers "source provenance, revision history, Bitcoin proof inspection, media playback, Web Capture history, commercial access, and comparison among competing Analysis Records."

⚠️ Every link in the chain is stored — `sourceArtifact`, `provenance.source`, the content-addressed artifact store, the revision chain — and record IDs are passed into the prompt. What's missing is the binding from a *statement in the answer* back to the records that support it, and the surfacing of the graph path that justified each result.

Two concrete blockers:

- The graph walk computes `paths` and discards them, so the traversal that justified a result is lost before output. (The reconstruction is also unreliable — it takes the first path ending at a node rather than a canonical one.)
- `relationshipRecallHits` carries a `reason` string per hit (`"supervisor:reportsTo"`, `"intersect-person:Fred"`) which is genuinely useful explainability data, and it is dropped at the boundary.

Both are cases of the system computing its own explanation and throwing it away.

---

## 9. The inference and privacy boundary

Alfred's premise is that personal memory stays under the user's control. That makes "what leaves the machine" an architectural property, not a setting.

DLOA defines three deployment profiles:

- **Private** — "Private retrieval and inference stay on hardware controlled by the user whenever the required local models are available."
- **Balanced** — "Private retrieval remains local. The system can send only the minimum selected context to approved external inference providers when local hardware is insufficient."
- **Performance** — "The system can select the most capable approved model regardless of location, subject to the user's data permissions."

Note what is constant across all three: **retrieval stays local.** Only inference relocates, and only the minimum selected context travels. Retrieval is the privacy-critical half because it touches the whole corpus, while inference sees only the bounded context the ranker chose.

This is also where the public/private boundary is enforced. The PRD treats it as architectural (§3.11, §35.3): private memory and public knowledge have a hard boundary, publication is explicit and policy-gated, and `visibility` (`private`/`shared`/`public`) sits on every record.

⚠️ Partially implemented. `visibility` is stored per record and defaults to `private`. But there is no profile mechanism, and two paths currently send memory content to OpenAI regardless of that flag:

- **Link discovery** transmits a 400-row catalog of record names and summaries ([§4.5](#45-where-edges-come-from)) — by design the most salient high-level nodes in the corpus.
- **Embedding rebuild** transmits `name` + `search_text` for every embedded record.

Both are deliberate, user-initiated actions rather than background leakage, and `search_text` is metadata-rich rather than raw content. But neither consults `visibility`, and the `Private` profile as specified would require local models for both. `docs/local-embeddings-mac-mini.md` describes that path as unimplemented.

Also absent, and only relevant once a record crosses the boundary: signatures and anchoring ([§3.6](#36-signatures-and-timestamp-anchoring)), signed Policy Lists for provider-side filtering, and competing Analysis Record comparison.

---

## 10. Implementation status

### 10.1 Summary

| Area | Status |
| --- | --- |
| Canonical filesystem store, content addressing | ✅ |
| Five-type record model, bi-temporal, provenance | ✅ |
| `dref` relationships, reified assertions | ✅ |
| Forward + reverse traversal | ✅ |
| Lexical full-text (leg 1) | ⚠️ BM25 score discarded |
| Entity matching (leg 2) | ✅ |
| Graph traversal (legs 3–4) | ⚠️ no decay, no edge weighting, fixed 2 hops |
| Temporal (leg 5) | ⚠️ coarse windows only; no freshness intervals |
| Geographic (leg 6) | ❌ |
| Provenance filtering (leg 7) | ⚠️ fuzzy boosts, not constraints |
| Vector similarity (leg 8) | ⚠️ built, not wired |
| Source files and media (leg 9) | ✅ local; ❌ multi-transport |
| Relationship recall | ✅ strong, narrow vocabulary |
| Supersession | ⚠️ stored; not filtered at retrieval |
| Contradiction / corroboration queries | ❌ edges exist, no query path |
| Confidence / importance / in-degree / reputation in ranking | ❌ |
| Weighted RRF fusion | ❌ additive ladder |
| Reranking | ❌ |
| Bounded context (token budget) | ❌ item counts only |
| Evidence classes in prompt | ❌ |
| Citation trails | ⚠️ data stored, paths discarded |
| Local inference profiles | ❌ |
| Signatures / anchoring / distributed layer | ❌ |

Two notes on current configuration: `.env.example` ships `ALFRED_MEMORY_PROVIDER_ID=memory.local`, which selects the **legacy JSONL keyword provider** — everything in this document is opt-in via `memory.oip-local`. And `POST /search` tags results `via: "semantic"` while the backend is lexical plus graph; the iOS fallback correctly reports `via: "lexical"`.

### 10.2 Correctness defects

These are bugs against the current design, not gaps against the target. All three silently degrade results rather than failing visibly.

**Superseded facts are not filtered from the main retrieval path.** Supersession is encoded at index time as a *searchable token*, not a filterable column ([sqlite-index.ts:664-667](../packages/memory/src/oip-local/indexes/sqlite-index.ts#L664-L667)):

```ts
if (typeof alfred?.supersededBy === "string" && alfred.supersededBy) {
  parts.push("__alfred_superseded__");
}
```

`relationship-recall.ts` and `link-discovery.ts` check `isSuperseded` properly. BM25, name seeding, graph expansion, intent boosts, and temporal windows apply no filter at all — so a corrected fact can be retrieved and presented as current, and because expansion is undirected it can also be *reached through* a superseded assertion. Given that supersession is a headline property of the design, enforcement in two of several paths is the most consequential defect here.

Fix: a `superseded_by` column on `records`, filtered in `searchFts`, `findByName`, `edgesFrom`, and `edgesTo` — with an explicit opt-in for historical queries.

**BM25 ranking is discarded by a sign error** ([fts-index.ts:19](../packages/memory/src/oip-local/indexes/fts-index.ts#L19)):

```ts
score: 1 / (1 + Math.max(0, r.rank))
```

SQLite's `bm25()` returns **negative** values, more negative meaning a better match — which is why the SQL correctly says `ORDER BY rank`. So `Math.max(0, rank)` clamps every genuine match to `0`, and every lexical hit receives exactly `1.0` → a flat `0.4 + 1 * 0.4 = 0.8`. A record matching five query terms scores identically to one matching one. Relative order survives only incidentally, through stable sort over SQL-ordered rows, so any later boost reorders the lexical set arbitrarily.

Fix: `1 / (1 + Math.max(0, -r.rank))`, or normalize against the best rank in the batch.

**`findSelfEntity` is an uncached O(n) disk scan on the hot path** ([relationship-recall.ts:65](../packages/memory/src/oip-local/relationship-recall.ts#L65)):

```ts
for (const row of deps.sqlite.listByType("Entity", 8000)) {
  const rev = await deps.packages.readCurrent(row.logical_id);
  if (alfred.isSelf !== true) continue;
```

Up to 8,000 manifest+revision pairs — two file reads each — to find one flagged node, on **every query containing a first-person pronoun**, which `seedSelf` makes nearly every conversational query. `boostContactDetails` calls it a second time in the same request. For a voice assistant with latency budgets this is the most likely real-world performance problem in the system.

Fix: an indexed `is_self` column, or cache the resolved DID per provider instance.

### 10.3 Smaller notes

- `canonical-json.ts` placeholders **any** key named `revision` at any nesting depth, so a nested `schema.revision` would be silently blanked before hashing.
- `normalizeId` in `graph-index.ts` strips a `#revision` fragment only when the ID already carries the `did:memory:` prefix.
- [retrieval.ts:81](../packages/memory/src/oip-local/retrieval.ts#L81) has `/product|wine|product/i` — `product` duplicated in the alternation.
- A hardcoded `/wine|barolo|vino/` structured fallback and a `Date.parse("2026-01-01")` recency epoch are both PRD-example artifacts that have hardened into code; the epoch will skew as time passes.
- The phone projection fakes a numeric `revision` from hash digits, so the iOS client cannot order revisions correctly.
- Three other retrieval implementations coexist (legacy JSONL, test fake, iOS 500-record lexical mirror), so ranking behavior differs by surface and only the OIP path has graph or relationship recall.

### 10.4 Suggested ordering

Correctness first, then the signal layer, then new legs. The layering rule ([§2](#2-the-layering-rule)) means none of this risks the corpus.

1. **Filter superseded records** — four `WHERE` clauses. Today Alfred can confidently state a fact it knows was corrected.
2. **Fix the BM25 sign** — one line, restores a signal currently thrown away.
3. **Index `isSelf` and cache the self DID** — removes up to 16,000 file reads per conversational turn.
4. **Add a token budget to `PromptAssembler`** ([§8.1](#81-bounded-context)).
5. **Label evidence classes in the prompt** ([§8.2](#82-evidence-classes)) — prompt formatting over fields that already exist.
6. **Preserve graph paths and hit reasons** ([§8.3](#83-citation-trails)) — unblocks both reranking and citation trails.
7. **Rework fusion into weighted RRF** with configurable weights, and bring in `confidence` and `memoryImportance`, which are already stored ([§7.2](#72-ranking-signals)). Do this *before* adding legs, so new signals don't require retuning constants by hand.
8. **Wire the vector index** as a real leg, including vector hits as graph seeds ([§5.8](#58-vector-similarity)). This is what makes "graph-grounded hybrid retrieval" true rather than aspirational.
9. **Contradiction and corroboration queries** ([§7.2](#72-ranking-signals)) — edges already exist; corroboration requires source-independence logic to be meaningful.
10. **Geographic indexing** ([§5.6](#56-geographic-filtering)) — start with `Place` containment via `isPartOf`, which is nearly free, before coordinates.
11. **Structured provenance filtering** ([§5.7](#57-provenance-filtering)) — promote source type from text synonym to filterable column.
12. **Local inference profiles** ([§9](#9-the-inference-and-privacy-boundary)) — requires local embedding and extraction models.

---

## 11. Summary

The architecture's thesis is that personal and public memory need the same substrate: a typed, bi-temporal, reified knowledge graph over a content-addressed store, retrieved by several complementary legs and fused into a bounded, attributable context. Alfred is the private instance and HYPATIA the public one, and the DLOA draft cites Alfred as the validation that the approach works.

**What is built is the expensive, hard-to-retrofit half.** Content addressing, append-only revisions, logical-versus-content identity, bi-temporality, reification, provenance chains, and supersession are all done, and they are what make the remaining signals *possible* — you cannot weight corroboration without per-fact provenance, or answer historical questions without bi-temporality. The disposable-index rule means the entire retrieval layer can be rebuilt without touching the corpus.

**What is thin is the retrieval and ranking half.** Three of nine legs are missing or unwired, the fusion layer is a hand-tuned additive ladder, and a striking number of signals are faithfully extracted, stored, and then never read — `confidence`, `memoryImportance`, in-degree, `contradicts`, `reinforces`. The recurring pattern is that **the storage model is consistently richer than the retrieval layer knows how to exploit.** That is the right direction to be lopsided in, but it is where the remaining work is.

The one gap that changes the system's character rather than its quality is vector similarity. Without it, every query whose words don't overlap the stored record fails — and fails silently, by handing the model a plausible-looking wrong candidate set. The graph answers "what is related to this thing"; vectors answer "what did they mean"; lexical answers "what exactly did they say." The design is explicit that no one of these dominates, and equally explicit that each is required.

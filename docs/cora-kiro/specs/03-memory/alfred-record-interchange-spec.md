# Alfred memory record interchange specification

**Purpose:** Define the canonical **on-disk revision JSON** Alfred uses so CORA (or any peer) can read and write **interchangeable** memory records.

**Source of truth:** `packages/memory/src/oip-local/schemas.ts`, `package-store.ts`, `canonical-json.ts`, `ids.ts`, `hashing.ts`, `dref.ts`, `schema-org.ts`, plus write paths that populate fields (`conversation-memory.ts`, `knowledge-ingest.ts`, `self-identity.ts`, ingest modules).

**Not in scope:** Retrieval scoring, prompt budgets, or SQLite DDL as a compatibility surface. Indexes are rebuildable; **packages are the interchange unit**.

**Convention in this doc:**
- **MUST** — required for hash-compatible / schema-valid interchange.
- **SHOULD** — Alfred writers normally set this; importers ought to preserve it.
- **MAY** — optional / open; preserve on round-trip (passthrough).
- **Derived** — not stored on the revision (or not part of the hash contract).

---

## 1. Package layout (the interchange unit)

Each logical record is a **package directory**, not a lone JSON file.

```text
{storeRoot}/
  storage-format.json
  memory/packages/{logicalId}/
    manifest.json
    README.md                    # human label only; not hashed into revision
    artifact-refs.json           # { "artifacts": [...] }
    revisions/
      sha256-{hex}.json          # one file per immutable revision
  artifacts/sha256/{ab}/{cd}/…   # byte payloads for Artifact records
  indexes/                       # disposable — do not interchange as truth
```

### 1.1 `storage-format.json`

From `StorageFormatSchema` (`schemas.ts` L99–105) and `STORAGE_FORMAT_VERSION = 1`:

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `version` | positive int | MUST | Currently `1` |
| `hashAlgorithm` | `"sha256"` | MUST | Literal |
| `createdAt` | string (ISO) | MUST | Store creation time |
| `description` | string | MAY | e.g. `"Alfred OIP-local memory store"` |

### 1.2 `manifest.json`

From `PackageManifestSchema` (`schemas.ts` L90–96):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id` | `did:memory:…` | MUST | Same as revision `id` (logical, no `#revision`) |
| `type` | enum below | MUST | Must match package type for all revisions |
| `currentRevision` | `sha256:…` | MUST | Tagged hash of head revision |
| `createdAt` | string | MUST | Package birth; preserved across appends |
| `updatedAt` | string | MUST | Updated on each `appendRevision` |

### 1.3 Revision file naming

- File: `sha256-{hex}.json` where the tagged hash is `sha256:{hex}` (`hashing.ts` L27–29).
- Pretty-printed JSON on disk; **content hash is over canonical JSON**, not the pretty file (`package-store.ts` L238–249, `canonical-json.ts`).

---

## 2. Identity

### 2.1 Logical ID and DID

| Form | Example | Meaning |
| --- | --- | --- |
| Logical id | `01K3S8YB…` (ULID) | Directory name under `packages/` |
| Logical DID | `did:memory:01K3S8YB…` | Stable identity of the continuing thing |
| Revision-pinned DID | `did:memory:01K3S8YB…#sha256:abc…` | Exact historical bytes |

Rules (`ids.ts`):

- Prefix MUST be `did:memory:`.
- New packages: `ulid()` → `toMemoryDid`.
- Parsing strips `#fragment` for logical id; fragment is a tagged hash.

### 2.2 Revision hash

1. Build draft with `revision: ""` (placeholder).
2. Canonicalize (`canonical-json.ts`): lexicographic object keys; arrays keep order; known timestamp keys normalized; `revision` forced to `""`.
3. SHA-256 hex of UTF-8 canonical bytes → `sha256:{hex}`.
4. Store final record with that `revision` value.

Identical content → same hash → append is a no-op return of existing file (`package-store.ts` L150–154).

### 2.3 Timestamp normalization (hash-affecting)

Keys in `TIMESTAMP_KEYS` (`canonical-json.ts` L26–42) are passed through `normalizeTimestamp`:

- Date-only `YYYY-MM-DD` kept as date-only.
- Other parseable values → `Date.toISOString()`.
- Unparseable strings left unchanged.

| Keys normalized |
| --- |
| `createdAt`, `updatedAt`, `learnedAt`, `observedAt`, `ingestedAt` |
| `validFrom`, `validUntil`, `validTimeStart`, `validTimeEnd`, `eventTime` |
| `remindAt`, `reminderCreatedAt`, `reminderCompletedAt`, `reminderLastSurfacedAt`, `reminderSnoozedUntil` |

**Interop note:** Nested objects with the same key names are also normalized (canonicalize walks recursively with the key). Unknown timestamp-like keys are **not** normalized unless listed.

---

## 3. Record types

`MemoryRecordType` (`schemas.ts` L3–8) — closed enum:

| `type` | Role |
| --- | --- |
| `Entity` | Person, org, place, product, concept, folder, … |
| `Episode` | Something that happened (event) |
| `Assertion` | Reified fact (`subject` / `predicate` / `object`) |
| `Observation` | Note, turn, extracted passage, atomic “memory” |
| `Artifact` | Content-addressed bytes + metadata |

The Zod schema is `.passthrough()` on the revision, `alfred`, and `provenance` — **unknown keys MUST be preserved** on round-trip even if a consumer does not understand them.

---

## 4. Top-level revision fields (complete)

Envelope: `MemoryRevisionSchema` (`schemas.ts` L40–86).

### 4.1 Identity & typing

| Field | Type | Req | Meaning |
| --- | --- | --- | --- |
| `id` | string, must start `did:memory:` | MUST | Logical DID (no `#revision` on the stored revision’s own `id`) |
| `type` | `Entity` \| `Episode` \| `Assertion` \| `Observation` \| `Artifact` | MUST | Record kind |
| `revision` | string (`sha256:…`) | MUST | Content hash of this revision |
| `previousRevision` | string \| `null` | MUST | Prior revision hash, or `null` for first |
| `schemaType` | string | SHOULD | Prefer full schema.org IRI, e.g. `https://schema.org/Person` |
| `schema` | object | SHOULD (default `{}`) | JSON-LD-ish payload; see §6 |
| `alfred` | object | SHOULD (default `{}`) | Alfred/CORA control metadata; see §5 |
| `drefs` | object | SHOULD (default `{}`) | Open map of predicate → DID or DID[]; see §7 |
| `provenance` | object | SHOULD (default `{}`) | How/when learned; see §8 |

### 4.2 Wall-clock & bi-temporal fields

| Field | Type | Req | Axis | Meaning |
| --- | --- | --- | --- | --- |
| `createdAt` | string | MUST | Package birth | Set once on create; **never overwritten** on append (`package-store.ts` L139) |
| `updatedAt` | string | MUST | Revision write time | Set to `now` on every append |
| `learnedAt` | string | SHOULD | **Knowledge time** | When the system stored/learned this; defaults to `now` on create (`package-store.ts` L98) |
| `validFrom` | string \| `null` | MAY | **Valid time start** | When the fact became true in the world |
| `validUntil` | string \| `null` | MAY | **Valid time end** | When the fact stopped being true; `null`/absent = open-ended / current |
| `validTimeStart` | string | MAY | **Event time start** | When an episode/event occurred (start) |
| `validTimeEnd` | string | MAY | **Event time end** | When an episode/event ended |
| `eventTime` | string | MAY | Event instant | Recognized for hash normalization; **not** declared on Zod schema (passthrough). Prefer `validTimeStart`/`validFrom` for new writers |
| `observedAt` | string | MAY | Observation time | Typical on `Observation` |
| `ingestedAt` | string | MAY | Ingest clock | Typical on `Artifact` |

**Semantics CORA MUST preserve for interchange:**

1. **Knowledge time** (`learnedAt`) ≠ **valid time** (`validFrom`/`validUntil`) ≠ **event time** (`validTimeStart`/`validTimeEnd`).
2. Conversational Alfred often sets only `learnedAt = now` and leaves valid/event null — that is a **write-path habit**, not a schema prohibition. Bulk/knowledge ingest *does* set `validFrom`/`validUntil` and episode starts/ends (`knowledge-ingest.ts` L338–339, L380–381, L441–442).
3. SQLite maps these as (`sqlite-index.ts` L109–116, L249–256):

| Revision field | `temporal` column |
| --- | --- |
| `validFrom` | `valid_from` |
| `validUntil` | `valid_until` |
| `learnedAt` | `learned_at` |
| `validTimeStart` | `event_start` |
| `validTimeEnd` | `event_end` |

### 4.3 Convenience / type-specific top-level fields

These duplicate or shortcut values also often present in `schema` / `drefs`. All are optional at the Zod layer; type conventions below say when writers SHOULD set them.

| Field | Type | Typical on | Meaning |
| --- | --- | --- | --- |
| `name` | string | Entity, Episode, Assertion, Observation | Display label |
| `text` | string | Observation, Episode, Assertion | Free text / summary |
| `subject` | string (DID or literal) | Assertion | Subject of the fact |
| `predicate` | string | Assertion | Semantic relation name (e.g. `worksAt`) |
| `object` | string \| number \| boolean \| `null` | Assertion | Object: DID or literal |
| `participants` | string[] | Episode | Participant DIDs |
| `location` | string | Episode | Place DID (or literal; only DIDs become edges) |
| `speaker` | string | Observation / Episode | Speaker DID or label |
| `sourceArtifact` | string | many | Artifact DID |
| `contentHash` | string | Artifact | Tagged or hex content hash of bytes |
| `mimeType` | string | Artifact | MIME type |
| `byteSize` | nonneg int | Artifact | Size in bytes |
| `originalFilename` | string | Artifact | Original name |
| `storedAt` | string | Artifact | Path or locator inside artifact store |
| `supersedes` | string[] | any | DIDs this record claims to supersede |
| `contradicts` | string[] | any | DIDs this record contradicts |
| `reinforces` | string[] | any | DIDs this record reinforces |

### 4.4 Reminder / scheduled surfacing fields

| Field | Type | Req | Meaning |
| --- | --- | --- | --- |
| `remindAt` | string \| `null` | MAY | When to surface; date-only or datetime |
| `reminderStatus` | string | MAY | e.g. pending / completed / snoozed (open string in schema) |
| `reminderReason` | string | MAY | Why remind |
| `reminderTimezone` | string | MAY | IANA zone |
| `reminderLastSurfacedAt` | string \| `null` | MAY | Last surface time |
| `reminderSnoozedUntil` | string \| `null` | MAY | Snooze end |
| `reminderCompletedAt` | string \| `null` | MAY | Completion time |

Extraction contract also mentions `reminderRecurrence` (`extraction-contract.ts` L19) — **not** on `MemoryRevisionSchema`; if written, it lands via passthrough and SHOULD be preserved.

Date-only `remindAt` sorts as end-of-day UTC in the reminder index (`remindAtSortKey`, `sqlite-index.ts` L607–615) — index behaviour, not a revision field.

### 4.5 Fields deliberately **not** on the revision

| Concern | Where it lives |
| --- | --- |
| Embeddings / vectors | Derived vector index only |
| Salience / decay scores | Not stored on Alfred revisions |
| FTS `search_text` | Derived at index time (`buildSearchText`) |
| Graph adjacency | Derived from drefs at index time |
| Signatures / Bitcoin anchors | Not implemented on Alfred |

---

## 5. `alfred` object (control metadata)

Typed keys (`AlfredMetaSchema`, `schemas.ts` L27–38) plus **passthrough**.

### 5.1 Declared fields

| Field | Type | Req | Meaning |
| --- | --- | --- | --- |
| `entityClass` | string | SHOULD on Entity | Short class: `Person`, `Place`, `Organization`, `Product`, `Thing`, or ingest-specific (`audio_note_file`, `uploaded_document`, memory `kind`, …) |
| `confidence` | number 0–1 | SHOULD | Numeric confidence |
| `confidenceLabel` | enum | MAY | `"confirmed"` \| `"high"` \| `"medium"` \| `"low"` \| `"inferred"` |
| `visibility` | enum | SHOULD | `"private"` \| `"shared"` \| `"public"` |
| `owner` | string | MAY | Owner id / profile |
| `assertionType` | enum | SHOULD on Assertion | `"explicit"` \| `"inferred"` \| `"extracted"` |

### 5.2 Passthrough keys Alfred **actually uses** (MUST preserve)

These are not in the Zod object keys but are load-bearing:

| Field | Type | Meaning | Writers |
| --- | --- | --- | --- |
| `isSelf` | boolean | Marks the user’s own Entity | `self-identity.ts`; relationship recall requires `=== true` |
| `supersededBy` | string (DID) | Soft-supersession target; record should be treated as non-current | merges, Clean Index, self placeholder retirement |

When `alfred.supersededBy` is a non-empty string, FTS `search_text` also gains the token `__alfred_superseded__` (`sqlite-index.ts` L697–699; `dedupe-graph.ts` exports `SUPERSEDED_SEARCH_MARKER`). That token is **derived at index time**, not a revision field.

### 5.3 Confidence mapping (knowledge export → alfred)

From `knowledge-ingest.ts` when ingesting export confidence labels:

| Export confidence | ≈ `alfred.confidence` | `confidenceLabel` (entities) | `assertionType` |
| --- | --- | --- | --- |
| `explicit` | high (~1.0 path) | `confirmed` | via `assertionType()` helper |
| `supported` | mid-high | `high` | … |
| `tentative` | low | `low` | … |
| `superseded` | inferred path | `inferred` | … |

Exact numeric mapping is in `confidenceToScore` in that file — preserve whatever numbers are already on a record rather than re-deriving on import.

---

## 6. `schema` object (semantic payload)

Open `Record<string, unknown>` with conventions:

### 6.1 Universal conventions

| Key | Type | Notes |
| --- | --- | --- |
| `@type` | string | Short schema.org type name (`Person`, `Event`, `Statement`, …) **or** full IRI — Alfred writers mix both; `schemaType` top-level SHOULD hold the IRI |
| `name` | string | Display name (often mirrored to top-level `name`) |
| `description` | string | Longer description |
| `text` | string | Body text (observations / assertions) |
| `url` | string | Indexed into FTS |
| `keywords` | string | Sometimes comma-joined topics |
| `alternateName` | string[] | **Aliases** — indexed into FTS (`sqlite-index.ts` L692–693); primary alias store for entity resolution at retrieve |
| `author` | string | Indexed |
| `email` | string | Person contact; indexed |
| `telephone` | string | Person contact; indexed |
| `birthDate` | string | Prefer `YYYY-MM-DD` or `--MM-DD`; FTS expands month names |
| `category` | string | e.g. wine Product |
| `geo` / lat/long | various | Intended for places; no geospatial index in Talk today |

Helpers: `schema-org.ts` (`schemaOrgPerson`, `schemaOrgPlace`, `schemaOrgProduct`, `schemaOrgEvent`).

### 6.2 By record type (writer conventions)

**Entity — Person**

```json
{
  "schemaType": "https://schema.org/Person",
  "name": "James Nosal",
  "schema": {
    "@type": "Person",
    "name": "James Nosal",
    "alternateName": ["James", "Nosal"],
    "email": "james.nosal@example.gov",
    "telephone": "+1-555-0100",
    "birthDate": "1975-03-12"
  },
  "alfred": { "entityClass": "Person", "visibility": "private", "isSelf": false }
}
```

Self entity: same shape with `"alfred": { "isSelf": true, "entityClass": "Person", … }`.

**Entity — Organization / Place / Product / Thing**

- `entityClass` matches the short class.
- `schema.@type` / `schemaType` use the matching schema.org type from `SCHEMA_ORG` (`schema-org.ts` L3–18).

**Assertion**

```json
{
  "type": "Assertion",
  "name": "Devon worksAt USPTO",
  "subject": "did:memory:…",
  "predicate": "worksAt",
  "object": "did:memory:…",
  "schema": { "@type": "Statement", "name": "Devon worksAt USPTO", "text": "…" },
  "drefs": { "subject": "did:memory:…", "object": "did:memory:…" },
  "alfred": { "assertionType": "explicit", "confidence": 0.9, "visibility": "private" },
  "learnedAt": "2026-11-13T15:00:00.000Z",
  "validFrom": null,
  "validUntil": null
}
```

Notes:

- Semantic predicate lives on **`predicate`**, not as the edge label in SQLite. Indexed edges use field names `subject` / `object` (and dref keys).
- `object` MAY be a DID **or** a literal (e.g. birth date string for `hasBirthDate`). Only DID-valued objects become graph edges (`dref.ts` L98–103).

**Episode**

```json
{
  "type": "Episode",
  "name": "Dinner at Sarah's",
  "schemaType": "https://schema.org/Event",
  "schema": { "@type": "Event", "name": "Dinner at Sarah's", "description": "…" },
  "participants": ["did:memory:…"],
  "location": "did:memory:…",
  "validTimeStart": "2026-12-24T18:00:00-08:00",
  "validTimeEnd": null,
  "drefs": {
    "hostedBy": "did:memory:…",
    "occurredAt": "did:memory:…",
    "involved": "did:memory:…"
  }
}
```

**Observation**

```json
{
  "type": "Observation",
  "name": "short title",
  "text": "full note body",
  "observedAt": "2026-11-13T15:00:00.000Z",
  "schemaType": "https://schema.org/CreativeWork",
  "schema": { "@type": "CreativeWork", "name": "short title", "text": "full note body" },
  "alfred": { "visibility": "private", "confidence": 0.85, "assertionType": "explicit" }
}
```

**Artifact**

Top-level: `contentHash`, `mimeType`, `byteSize`, `originalFilename`, `storedAt`, `ingestedAt`; `schemaType` often `https://schema.org/MediaObject` / `ImageObject` / `VideoObject` / `AudioObject`.

---

## 7. References (`drefs` and harvested edges)

### 7.1 What is a dref?

Any string value that is a `did:memory:…` URI (optional `#sha256:…` fragment). Arrays of such strings are multi-edges.

### 7.2 Harvest rules (`collectDrefs`, `dref.ts` L95–126)

Edges are **harvested**, not separately declared. From a revision, Alfred emits `{ predicate, target }` for:

| Source | Predicate used in `edges` table |
| --- | --- |
| Top-level `subject` | `subject` |
| Top-level `object` | `object` |
| Top-level `location` | `location` |
| Top-level `speaker` | `speaker` |
| Top-level `sourceArtifact` | `sourceArtifact` |
| Top-level `participants` (array) | `participants` |
| Top-level `supersedes` / `contradicts` / `reinforces` | same names |
| Each key in `drefs` | that key |
| `provenance.source` if it is a DID string | `provenance.source` |

Non-DID values are skipped (literals stay literals).

**Interop MUST:** When writing Assertions, set **both** top-level `subject`/`object` **and** `drefs.subject` / `drefs.object` (Alfred’s conversational and knowledge writers do this). Relying on only one form is fragile for tooling that reads one path.

### 7.3 Common `drefs` keys seen in writers

| Key | Typical meaning |
| --- | --- |
| `subject`, `object` | Assertion ends |
| `sourceArtifact` | Provenance artifact |
| `hostedBy`, `occurredAt`, `involved` | Episode structure |
| `related` | Observation ↔ entities |
| `session` | Conversation session id (MAY be non-DID; then no edge) |
| `about`, `isPartOf`, `relatedTo` | Generic links |
| Open vocabulary | Any camelCase relation |

---

## 8. `provenance` object

Declared (`ProvenanceSchema`, `schemas.ts` L12–25) + passthrough.

### 8.1 Declared fields

| Field | Type | Meaning |
| --- | --- | --- |
| `source` | string | Source id — often an Artifact DID, path, or opaque id |
| `sourceType` | string | Coarse channel (see §8.2) |
| `speaker` | string | e.g. `"user"` |
| `author` | string | Author label |
| `learnedAt` | string | Often duplicated from top-level `learnedAt` |
| `confidence` | number 0–1 | Provenance confidence |
| `extractionMethod` | string | Finer method (see §8.3) |
| `model` | string | Model id if LLM-extracted |
| `modelVersion` | string | Model version |
| `sourceRevision` | string | Exact revision of a source package |

### 8.2 Observed `sourceType` values (open, but preserve)

| `sourceType` | Origin |
| --- | --- |
| `conversation_extraction` | Talk / conversational memory |
| `conversation_turn` | `commitTurn` observation |
| `knowledge_export_json` | Structured knowledge export |
| `knowledge_export_markdown` | Markdown knowledge export |
| `document_upload` | PDF/doc upload |
| `photo_upload` | Photo ingest |
| `audio_note` | Audio note ingest |
| `docs_folder` | Docs folder ingest |
| `x_notes_ingest` / `x_com` | X / notes ingest |
| `youtube` | YouTube (FTS special-cases) |
| `visible_edge_analysis` | Visible edge analysis |
| `link_discovery` | Concept hubs / link discovery |
| `graph_dedupe` | Clean Index / merge |
| `graph_editor` | Self / graph UI |
| `graph_view_report` | Graph report artifact |
| `artifact_ingest` | Generic artifact |

### 8.3 Observed `extractionMethod` values (non-exhaustive)

`conversational_memory`, `commitTurn`, `knowledge_ingest`, `knowledge_file`, `document_upload`, `document_page_chunk`, `document_llm_extract`, `photo_vision`, `photo_ocr_chunk`, `photo_llm_extract`, `audio_note_folder`, `audio_note_file`, `audio_note_episode`, `audio_note_photo`, `audio_note_video`, `docs_folder_ingest`, `docs_heading_chunk`, `docs_llm_extract`, `x_notes_ingest`, `notes_inbox_brief`, `visible_edge_analysis`, `visible_context`, `event_link`, `link_discovery`, `concept_hub`, `clean_index`, `clean_index_retarget`, `set_self`, `set_self_migrate`, `graph_view_report`, plus memory `kind` strings for atomic memories.

### 8.4 Passthrough provenance keys used in FTS (`buildSearchText`)

Preserve if present: `sourcePath`, `relPath`, `originalFilename`, `folderLabel`, `noteName`, `noteFolder`, `noteNames` (array).

---

## 9. Assertion predicates (Alfred’s working vocabulary)

**Not a closed enum** in schema — any string is legal. Interchange SHOULD use these spellings when expressing the same relations Alfred already stores, so shared graphs and relationship recall stay aligned.

### 9.1 Employment / workplace

| Predicate | Direction / notes |
| --- | --- |
| `worksAt`, `employedBy`, `hiredBy` | Present employment (recall treats as present) |
| `workedAt`, `formerlyWorkedAt` | Past employment |
| `worksWith`, `colleagueOf`, `teammateOf` | Coworker links |
| `workplaceRole` | Role at workplace |
| `partOf`, `memberOf`, `runs` | Org structure |

### 9.2 Supervision

| Predicate | Notes |
| --- | --- |
| `reportsTo`, `hasSupervisor` | Subject reports to object |
| `supervisorOf`, `manages`, `bossOf` | Inverse / outbound from boss |

### 9.3 Family / home

| Predicate | Notes |
| --- | --- |
| `spouseOf`, `marriedTo`, `partnerOf`, `wifeOf`, `husbandOf` | Spouse |
| `parentOf` | Parent |
| `livesIn`, `livesAt`, `homeIs`, `residesIn` | Home / residence |

### 9.4 Personal attributes & achievements

| Predicate | Object typically |
| --- | --- |
| `hasBirthDate` | Literal date string (and/or Person.`schema.birthDate`) |
| `inventorOf`, `founderOf`, `cofounderOf` | Thing / org DID |

### 9.5 Episode / misc

| Predicate | Notes |
| --- | --- |
| `served` | Episode served product (tests) |
| Open | Knowledge-export relationships pass `predicate` through unchanged |

---

## 10. Supersession & contradiction (fields vs behaviour)

| Mechanism | Field | Behaviour in Alfred today |
| --- | --- | --- |
| Soft merge / retire | `alfred.supersededBy` → DID | Relationship recall skips; FTS gets `__alfred_superseded__` |
| Explicit claim arrays | `supersedes` / `contradicts` / `reinforces` | Harvested as edges; conversational path rarely sets them |
| Valid-time close | `validUntil` | Stored; **Talk retrieve does not filter on it** |
| In-place retarget | same Assertion package, new revision | Used for some employment / birthdate updates |

**Interop:** Always preserve `alfred.supersededBy` and the three arrays. Do not invent automatic same-subject+predicate retirement unless both systems agree — Alfred does **not** generally auto-set `validUntil` on the old assertion when a new one arrives.

---

## 11. Self node

| Property | Spec |
| --- | --- |
| Durable flag | `alfred.isSelf === true` on exactly one preferred Person Entity |
| Resolution | Scan / cache of packages with that flag (`self-identity.ts`, `relationship-recall.ts`) |
| Contact fields | Prefer `schema.email`, `schema.telephone`, `schema.birthDate` on that Entity |
| Placeholder retirement | Old “User” placeholder gets `alfred.isSelf: false` and `alfred.supersededBy: <selfDid>` |

There is **no** separate self table. For O(1) lookup CORA may index the flag; the **interchange** form remains the boolean on the Entity revision.

---

## 12. Aliases / entity resolution (record side)

| Mechanism | Where |
| --- | --- |
| Primary name | Top-level `name` and/or `schema.name` |
| Aliases | `schema.alternateName: string[]` |
| FTS | Both name and alternateName enter `search_text` |
| Export ingest | `aliases` on export entities → written into `alternateName` |

There is no separate alias table. Fuzzy match at query time is a consumer concern; the portable fact is `alternateName`.

---

## 13. Append / create semantics (for writers)

### Create (`createPackage`)

- Generates logical id unless provided.
- Sets `previousRevision: null`, `createdAt`/`updatedAt`/`learnedAt` (default now).
- Defaults empty objects for `schema`, `alfred`, `drefs`, `provenance`.

### Append (`appendRevision`)

- Spreads previous revision, applies patch.
- **Preserves** `id`, `createdAt`.
- Sets `previousRevision` to prior `revision`, `updatedAt` to now.
- **Merges** objects: `alfred`, `drefs`, `provenance` are shallow-merged (`{ ...old, ...patch }`), not replaced wholesale unless the patch replaces nested keys intentionally.
- `schema` replacement: patch `schema` **replaces** previous schema object if provided (`patch.schema ?? current.schema`) — writers MUST pass a full schema when updating schema fields.

---

## 14. Minimal valid examples

### 14.1 Minimal Entity

```json
{
  "id": "did:memory:01EXAMPLEENTITY0000000000",
  "type": "Entity",
  "revision": "sha256:…",
  "previousRevision": null,
  "schemaType": "https://schema.org/Person",
  "schema": { "@type": "Person", "name": "Ada" },
  "alfred": { "entityClass": "Person", "visibility": "private" },
  "drefs": {},
  "provenance": {},
  "name": "Ada",
  "createdAt": "2026-01-01T00:00:00.000Z",
  "updatedAt": "2026-01-01T00:00:00.000Z",
  "learnedAt": "2026-01-01T00:00:00.000Z"
}
```

### 14.2 Bi-temporal Assertion (preferred for interchange)

```json
{
  "id": "did:memory:01EXAMPLEASSERT000000000",
  "type": "Assertion",
  "revision": "sha256:…",
  "previousRevision": null,
  "name": "Sarah livesIn Denver",
  "text": "Sarah moved to Denver in June 2026",
  "subject": "did:memory:…sarah…",
  "predicate": "livesIn",
  "object": "did:memory:…denver…",
  "schema": { "@type": "Statement", "name": "Sarah livesIn Denver" },
  "drefs": {
    "subject": "did:memory:…sarah…",
    "object": "did:memory:…denver…"
  },
  "alfred": {
    "assertionType": "explicit",
    "confidence": 0.95,
    "confidenceLabel": "high",
    "visibility": "private"
  },
  "provenance": {
    "sourceType": "conversation_extraction",
    "extractionMethod": "conversational_memory",
    "speaker": "user",
    "learnedAt": "2026-08-20T18:00:00.000Z"
  },
  "createdAt": "2026-08-20T18:00:00.000Z",
  "updatedAt": "2026-08-20T18:00:00.000Z",
  "learnedAt": "2026-08-20T18:00:00.000Z",
  "validFrom": "2026-06-12",
  "validUntil": null
}
```

Here `validFrom` is **when the fact became true**; `learnedAt` is **when the system was told**. Interchange partners MUST keep both.

### 14.3 Episode with event time

```json
{
  "id": "did:memory:01EXAMPLEEPISODE00000000",
  "type": "Episode",
  "revision": "sha256:…",
  "previousRevision": null,
  "name": "Quality review",
  "schemaType": "https://schema.org/Event",
  "schema": { "@type": "Event", "name": "Quality review", "description": "…" },
  "participants": ["did:memory:…"],
  "validTimeStart": "2026-03-01T14:00:00.000Z",
  "validTimeEnd": "2026-03-01T15:30:00.000Z",
  "drefs": { "occurredAt": "did:memory:…place…" },
  "alfred": { "visibility": "private", "entityClass": "episode" },
  "provenance": { "sourceType": "knowledge_export_json", "learnedAt": "2026-03-02T09:00:00.000Z" },
  "createdAt": "2026-03-02T09:00:00.000Z",
  "updatedAt": "2026-03-02T09:00:00.000Z",
  "learnedAt": "2026-03-02T09:00:00.000Z"
}
```

Named-event temporal queries (“before the quality review”) need `validTimeStart`/`validTimeEnd` (or `validFrom`) populated on the episode — **storage supports it**; Alfred Talk scoring does not yet resolve named anchors.

---

## 15. Round-trip / compatibility checklist

| # | Rule |
| --- | --- |
| 1 | Preserve `did:memory:` ids; do not rewrite logical ids on import unless explicitly merging |
| 2 | Preserve full revision chain (`previousRevision`) when importing a package |
| 3 | Recompute `revision` only if body bytes change; use Alfred canonicalization if hashes must match |
| 4 | Never drop unknown keys under root / `alfred` / `provenance` / `schema` / `drefs` |
| 5 | Keep `learnedAt`, `validFrom`, `validUntil`, `validTimeStart`, `validTimeEnd` as independent fields |
| 6 | Keep `alfred.isSelf` and `alfred.supersededBy` exactly |
| 7 | Keep `schema.alternateName` arrays for aliases |
| 8 | Assertions: keep `predicate` + DID `subject`/`object` + matching `drefs` |
| 9 | Do not require SQLite / FTS / vectors for interchange |
| 10 | `type` is closed (5 values); predicates and `entityClass` are open strings |
| 11 | Prefer schema.org IRIs in `schemaType`; short `@type` in `schema` is fine |
| 12 | Embeddings are out of band — do not stuff vectors into the revision JSON |

---

## 16. Field index (A–Z)

Quick lookup of **every named field** in the Zod envelope + documented passthrough / related package files.

| Name | Location |
| --- | --- |
| `@type` | `schema` |
| `alfred` | root |
| `alternateName` | `schema` |
| `assertionType` | `alfred` |
| `author` | `provenance`, `schema` |
| `birthDate` | `schema` |
| `byteSize` | root |
| `confidence` | `alfred`, `provenance` |
| `confidenceLabel` | `alfred` |
| `contentHash` | root |
| `contradicts` | root |
| `createdAt` | root, manifest, storage-format |
| `currentRevision` | manifest |
| `description` | `schema`, storage-format |
| `drefs` | root |
| `email` | `schema` |
| `entityClass` | `alfred` |
| `eventTime` | root passthrough (hash-normalized) |
| `extractionMethod` | `provenance` |
| `hashAlgorithm` | storage-format |
| `id` | root, manifest |
| `ingestedAt` | root |
| `isSelf` | `alfred` passthrough |
| `learnedAt` | root, `provenance` |
| `location` | root |
| `mimeType` | root |
| `model` / `modelVersion` | `provenance` |
| `name` | root, `schema` |
| `object` | root |
| `observedAt` | root |
| `originalFilename` | root; also provenance passthrough |
| `owner` | `alfred` |
| `participants` | root |
| `predicate` | root |
| `previousRevision` | root |
| `provenance` | root |
| `reinforces` | root |
| `remindAt` | root |
| `reminderCompletedAt` | root |
| `reminderLastSurfacedAt` | root |
| `reminderReason` | root |
| `reminderRecurrence` | extraction / passthrough |
| `reminderSnoozedUntil` | root |
| `reminderStatus` | root |
| `reminderTimezone` | root |
| `revision` | root |
| `schema` | root |
| `schemaType` | root |
| `source` | `provenance` |
| `sourceArtifact` | root |
| `sourceRevision` | `provenance` |
| `sourceType` | `provenance` |
| `speaker` | root, `provenance` |
| `storedAt` | root |
| `subject` | root |
| `supersededBy` | `alfred` passthrough |
| `supersedes` | root |
| `telephone` | `schema` |
| `text` | root, `schema` |
| `type` | root, manifest |
| `updatedAt` | root, manifest |
| `validFrom` / `validUntil` | root |
| `validTimeStart` / `validTimeEnd` | root |
| `version` | storage-format |
| `visibility` | `alfred` |

Provenance FTS passthrough: `sourcePath`, `relPath`, `folderLabel`, `noteName`, `noteFolder`, `noteNames`.

---

## 17. Related docs

| Doc | Role |
| --- | --- |
| [`alfred-implementation-mirror.md`](./alfred-implementation-mirror.md) | Behavioural mirror (retrieve, temporal scoring, divergences) |
| [`docs/memory-system-explained.md`](../../../memory-system-explained.md) | Narrative architecture; marks temporal query as partial |
| [`docs/memory-system.md`](../../../memory-system.md) | Short field examples |
| Code: `packages/memory/src/oip-local/schemas.ts` | Normative Zod envelope |

---

*This specification describes Alfred’s implemented record shape. Where PRD language describes additional fields (signatures, Bitcoin anchors, freshness TTL as first-class Observation intervals), those are **not** part of the interchange contract until present on revisions in code.*

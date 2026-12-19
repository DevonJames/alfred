# Alfred memory specification

**Status:** describes the implemented system, except entity class. Class, canonical names, unresolved mentions, typed identity, typed lookup, extraction, merge, class-aware retrieval, hiding superseded records, and repair are required behavior. Where the current store does not yet enforce a required class rule, the rule still stands. Where a field is stored and unused at answer time, this document says so.

Alfred memory is a graph of durable records. The files are the truth. SQLite, full-text search, and vectors are indexes that can be deleted and rebuilt from those files.

Talk, desktop text, iOS, and `@alfred/companion` read the same kind of store. The voice agent uses this store when the memory provider is unset or `memory.local`.

---

## 1. What a memory is

A memory is a **package**: one logical record with a stable id and a chain of immutable revisions. The current revision is the one retrieval loads.

There are five record types.

| Type | What it holds |
| --- | --- |
| `Entity` | A person, organization, place, product, project, or other named thing. The class is part of the record’s identity. See section 2.7 |
| `Episode` | Something that happened, with participants and a place |
| `Assertion` | A fact, stored as its own record: subject, predicate, object |
| `Observation` | A note, a user turn, or a passage taken from a document, photo, or recording |
| `Artifact` | The bytes of a file, addressed by content hash |

An assertion is a node, not a labeled edge. “Devon works at USPTO” is an `Assertion` whose `subject` points at Devon and whose `object` points at USPTO. The predicate `worksAt` lives on the assertion. A useful walk is therefore at least two hops: person, assertion, organization.

### 1.1 Identity

| Form | Meaning |
| --- | --- |
| Logical id | A ULID. The package directory name |
| `did:memory:<ulid>` | Stable id of the record |
| `did:memory:<ulid>#sha256:<hex>` | One exact revision |

A new revision keeps the same `id` and `createdAt`. `previousRevision` points at the prior hash. `updatedAt` is the time of the new revision. Identical content hashes to the same revision and is stored once.

The hash is SHA-256 over canonical JSON: object keys sorted, arrays left in order, known timestamp keys normalized, and `revision` hashed as an empty string. The file on disk is pretty-printed. The hash is not taken from that pretty form.

### 1.2 Package layout

```text
{storeRoot}/
  storage-format.json
  embedding-provider.json
  memory/packages/{logicalId}/
    manifest.json
    revisions/sha256-{hex}.json
  artifacts/sha256/...
  indexes/
    memory.sqlite
    vectors/
```

`storage-format.json` records format version `1` and hash algorithm `sha256`. `manifest.json` holds the logical id, type, current revision, `createdAt`, and `updatedAt`.

`indexes/` is disposable. Deleting it loses no memory.

---

## 2. Components of a revision

Every revision has this envelope. Unknown keys are kept.

| Field | Role |
| --- | --- |
| `id` | Logical DID |
| `type` | One of the five types |
| `revision` | Hash of this revision |
| `previousRevision` | Prior hash, or null |
| `schemaType` | schema.org IRI. Required on every `Entity`. See section 2.7 |
| `schema` | Semantic payload. On an `Entity`, `schema.@type` is required and must agree with `schemaType` and `alfred.entityClass` |
| `alfred` | Control metadata |
| `drefs` | Map of relation name to a DID, or a list of DIDs |
| `provenance` | How and when the record was learned |
| `createdAt` | Package birth. Never rewritten |
| `updatedAt` | This revision’s write time |
| `learnedAt` | When Alfred stored the fact |

### 2.1 Time

Three clocks are stored separately.

| Field | Clock |
| --- | --- |
| `learnedAt` | When the system was told |
| `validFrom` / `validUntil` | When the fact was true in the world. Null `validUntil` means still open |
| `validTimeStart` / `validTimeEnd` | When an episode occurred |
| `observedAt` | When an observation was made |
| `ingestedAt` | When an artifact was ingested |

Conversational writes usually set `learnedAt` and leave valid time empty. Knowledge ingest can set valid time and episode bounds. Retrieval today does not close `validUntil` and does not filter answers by it. See section 5.

### 2.2 Type fields

| Field | Typical type | Meaning |
| --- | --- | --- |
| `name` | any | Display label. On an `Entity`, the canonical name used with class to identify the record |
| `text` | Observation, Episode, Assertion | Body |
| `subject`, `predicate`, `object` | Assertion | The fact. `object` may be a DID or a literal such as a date |
| `participants`, `location` | Episode | Who was there, and where. `location`, when set, MUST be the DID of a `Place` |
| `speaker` | Observation, Episode | Who spoke |
| `sourceArtifact` | many | Artifact this record came from |
| `contentHash`, `mimeType`, `byteSize`, `originalFilename`, `storedAt` | Artifact | The stored bytes |
| `supersedes`, `contradicts`, `reinforces` | any | Explicit links to other records. Conversational writes rarely set them |
| `remindAt` and the reminder fields | any | When to surface a reminder |

### 2.3 `alfred`

| Key | Meaning |
| --- | --- |
| `entityClass` | Required on every `Entity`. Short class: `Person`, `Organization`, `Place`, `Product`, `Thing`, `project`, and the other declared classes in section 2.7 |
| `confidence` | 0 to 1 |
| `confidenceLabel` | `confirmed`, `high`, `medium`, `low`, or `inferred` |
| `visibility` | `private`, `shared`, or `public` |
| `assertionType` | `explicit`, `inferred`, or `extracted` |
| `isSelf` | True on the user’s own person entity |
| `supersededBy` | DID of the record that replaced this one |
| `scope` | `personal` or `project` |
| `projectIds` | Projects this record belongs to. `all` means every chat may use it |

### 2.4 `schema`

`schema` is open. On an `Entity`, `schema.@type` is required. Retrieval and indexing also read these keys when present: `name`, `description`, `text`, `url`, `keywords`, `alternateName`, `author`, `email`, `telephone`, `birthDate`, `category`.

Aliases live in `schema.alternateName`. There is no separate alias table. An alias helps search when it is copied into the full-text blob at index time.

### 2.5 Provenance

`provenance` records `source`, `sourceType`, `speaker`, `author`, `learnedAt`, `confidence`, `extractionMethod`, `model`, and `sourceRevision`. `sourceType` names the channel: conversation extraction, a user turn, a document upload, a photo, an audio note, a docs folder, X, YouTube, a knowledge export, and the other ingest paths.

### 2.6 Edges

Edges are harvested from the revision when it is indexed. A string that is a `did:memory:` id becomes an edge. The predicate is the field name.

Harvested fields: `subject`, `object`, `location`, `speaker`, `sourceArtifact`, `participants`, `supersedes`, `contradicts`, `reinforces`, every key in `drefs`, and `provenance.source` when that value is a DID.

A literal object, such as a birth date, stays a literal and does not become an edge.

An assertion writer sets both the top-level `subject` and `object` and the same ids in `drefs`.

### 2.7 Entity class and identity

Class is required for every `Entity`. It is part of identity, writing, lookup, merge, and retrieval.

Every `Entity` revision MUST carry all three of:

- `schemaType`, a schema.org IRI
- `schema.@type`
- `alfred.entityClass`

These three MUST agree. The mapping is fixed:

| `alfred.entityClass` | `schema.@type` | `schemaType` |
| --- | --- | --- |
| `Person` | `Person` | `https://schema.org/Person` |
| `Organization` | `Organization` | `https://schema.org/Organization` |
| `Place` | `Place` | `https://schema.org/Place` |
| `Product` | `Product` | `https://schema.org/Product` |
| `Thing` | `Thing` | `https://schema.org/Thing` |
| `project` | `Thing` | `https://schema.org/Thing` |
| `uploaded_document`, `docs_folder`, `uploaded_photo`, `photo_album`, `audio_note_folder`, `audio_note_file`, `audio_note_photo`, `audio_note_video` | `CreativeWork` | `https://schema.org/CreativeWork` |

An event is an `Episode` with `schema.@type` `Event` and `schemaType` `https://schema.org/Event`. It is not an `Entity`. An `Entity` with a missing, unknown, or conflicting class is invalid and MUST NOT be indexed as a resolved entity.

`Thing` is not a fallback for an uncertain name. A writer MAY use `Thing` only when the extractor has decided the mention is a named object and has decided it is not a person, organization, place, product, project, or ingest container. An uncertain name MUST NOT be written as `Thing`.

#### Canonical name

The display name is stored as written, after trimming leading and trailing space. The canonical name is the value used for identity and lookup. It is derived from the display name, or from an alias in `schema.alternateName`, by this required normalization:

1. Trim leading and trailing space.
2. Collapse each run of internal whitespace to one space.
3. Remove trailing punctuation: period, comma, semicolon, colon, and quotes.
4. Compare without regard to case.

“Mexico City”, “mexico city”, and “Mexico City.” are the same canonical name. The stored display name stays the form the writer chose.

An OCR variant such as “Mexico Gmy” is a different canonical name. It MUST NOT be rewritten into “Mexico City” by the normalizer. If a later pass believes the two strings name the same place, it MUST write `possibleSameEntity` and leave both records until identity is established.

An alias resolves to an entity only when the alias’s canonical form matches, the class matches, and exactly one entity of that class has that alias or canonical name. Two entities of the same class MUST NOT share a canonical name. A second write of that class and canonical name MUST reuse the existing record.

Identity is the pair of class and canonical name. A display name alone does not identify an entity. Two entities MAY share a display name only when their classes differ. “Mexico City” the `Place` and “Mexico City” a `Person`, if such a person existed, are different records. A writer MUST NOT reuse an existing entity unless both the canonical name and the class match.

Lookup is typed. A writer finds an entity by canonical name and class. If no record of that class exists, the writer creates a new record of that class. The writer MUST NOT fall back to the first name hit of another class.

First-name matching is allowed only for `Person` records, and only when exactly one `Person` matches. It MUST NOT match an `Organization` or a `Place`.

#### Unresolved mentions

A missing class is unresolved. It MUST NOT become `Person`, and it MUST NOT become `Thing`.

An unresolved mention is an `Observation`. It MUST carry:

- `text`, the raw string as seen
- `alfred.entityClass` omitted, or `alfred.mentionStatus` set to `unresolved`
- `provenance.source` pointing at the source observation or artifact when one exists
- `drefs.related` pointing at that source record when one exists

The mention MUST NOT be an `Entity`. A later resolution pass MAY create the typed entity, write an assertion from the source record to that entity, and append a revision of the mention observation with `alfred.mentionStatus` set to `resolved` and `drefs.resolvedTo` set to the new entity id. Until that pass, retrieval MAY return the mention as unresolved text. It MUST NOT present the mention as a person, place, or organization.

#### `possibleSameEntity`

`possibleSameEntity` is an `Assertion`. Its `subject` and `object` MUST be the DIDs of two `Entity` records of the same class. Its `predicate` MUST be `possibleSameEntity`. The writer MUST set top-level `subject` and `object` and the matching `drefs`.

This assertion MUST NOT merge, supersede, or retarget either entity. Both records stay independently retrievable. A later merge MAY collapse them only after identity is established, and only within that one class. A `possibleSameEntity` assertion MUST NOT be written between records of different classes.

#### Episodes

When an `Episode` sets `location`, that value MUST be the DID of an `Entity` whose class is `Place`. If the place is unresolved, the writer MUST leave `location` unset and keep the place string on the episode text or on an unresolved mention.

Extractors MUST emit class with the name. Document, photo, audio, knowledge, and conversation extractors MUST return separate lists or labeled items for people, organizations, places, and events. A capitalized phrase is not evidence that the string is a person. Cities, buildings, countries, agencies, companies, and OCR debris MUST NOT be written as `Person` records.

Merges cannot cross class. Clean Index, `supersededBy`, and any duplicate collapse MAY merge two `Person` records, or two `Place` records, when identity is established. They MUST NOT merge records of different classes. When identity is uncertain, the writer MUST write `possibleSameEntity` and leave both records in place.

Retrieval MUST preserve class. Name lookup used as a graph seed MUST return the class with each candidate. If the question or context indicates a place, retrieval MUST prefer `Place` records. If several classes share a name, retrieval MUST return the candidates separately and MUST NOT silently pick one. Answer formatting MUST label the class, so a `Place` is not presented as a `Person`. Ordinary retrieval MUST hide superseded records on every leg.

Repair MUST NOT rewrite history by changing the class of a record that already has a stable id, if that change would silently alter what earlier assertions referred to. The repair path finds `Entity` records whose class conflicts with their role in assertions or source text, creates the correctly typed record, retargets assertions to the new id, and marks the mistyped record superseded. Ordinary retrieval then hides that superseded record.

---

## 3. How memories are recorded

### 3.1 Create and revise

Creating a record allocates a ULID, writes the first revision, and points the manifest at it. A correction appends a revision. The old revision stays on disk.

`alfred`, `drefs`, and `provenance` are shallow-merged on append. A patch that includes `schema` replaces the previous schema object.

After a write, the current revision is indexed: the `records` row, the full-text row, harvested edges, the temporal row, project membership, and the personal flag.

### 3.2 A user turn

A user turn is stored as an `Observation` named `user turn`, with `provenance.sourceType` `conversation_turn`. The assistant reply is not stored as a memory.

If the chat belongs to a project, that observation is tagged with the project. A turn with no project is stored without a project id.

The same turn is also scanned by the conversational extractor. That extractor is a set of patterns, not a model call. It MUST emit class with each name, as section 2.7 requires. It can emit entities, assertions, and notes. Those are written as personal facts: `alfred.scope` is `personal`, or the provenance is `conversation_extraction` or `remember_memory`. A name whose class the extractor cannot determine MUST stay on the observation. It MUST NOT be written as a `Person`.

### 3.3 Conversational facts

Writing a conversational fact:

1. Resolves the user’s person entity by `alfred.isSelf`, or creates one.
2. Finds an entity by exact canonical name and class. If no record of that class exists, it creates one of that class. It MUST NOT reuse an exact-name hit of another class. A first name MAY match a longer stored name only when the record is a `Person` and exactly one `Person` matches, so “James” can resolve to “James Nosal”. That match MUST NOT select an `Organization` or a `Place`.
3. Writes or updates the assertion. The subject and object ids MUST be the typed records from step 2.

Assertion updates are keyed by the subject id, the predicate, and the object id. The display name `"{subject} {predicate}"` is a label only. Two entities that share a display name and differ in class MUST NOT share an assertion key.

| Case | Result |
| --- | --- |
| Same subject id, predicate, and object id | No new record |
| `worksAt` or `hasBirthDate` with a different object id, same subject id | The existing assertion is revised in place |
| Any other predicate whose subject id and predicate already exist | The old object is kept and the new fact is not written |
| A new subject id and predicate | A new assertion package |

A new fact does not automatically set `validUntil` or `supersededBy` on the previous fact. Soft retirement, `alfred.supersededBy`, is used when records are merged, when a placeholder self is replaced, and when Clean Index collapses duplicates. A merge MUST NOT collapse records of different classes, even when the names match.

### 3.4 Other writers

Documents, photos, audio notes, docs folders, X and YouTube notes, and knowledge exports each create their own packages: artifacts for the bytes, observations or episodes for the content, and entities and assertions when extraction finds them.

Each of those extractors MUST return people, organizations, places, and events as separate labeled items. The writer MUST look up and create entities by canonical name and class. A document that mentions Mexico City MUST create or reuse a `Place`, even if a `Person` named Mexico City already exists. OCR debris and other non-person strings MUST NOT be written as `Person` records. An uncertain mention MUST remain unresolved.

Each automatic source can be assigned one or more projects, or `all`. A file can belong to more than one project. Records written during that ingest inherit those project ids.

Document, photo, docs-folder, and audio ingest embed passages as the chunks are analyzed. Chat turns are embedded later, on a sweep, rather than during the turn. The sweep embeds up to 32 records that are missing a vector for the active embedding model.

### 3.5 The self record

The user’s entity is the `Entity` whose current revision has `alfred.isSelf` true. There is no separate self table. An older placeholder person is marked `isSelf` false and `supersededBy` the real self.

### 3.6 Projects and personal facts

A project is an `Entity` with `entityClass` `project`. It is not marked personal, so the project name is not treated as a fact about the user.

A record is personal when it is the self entity, when `alfred.scope` is `personal`, or when it came from conversational extraction or `remember_memory`.

### 3.7 Companion writes

`@alfred/companion` stores the same package format under its own data directory. `remember` writes an `Observation` with the given text and name. Spoken turns go through the same session commit path as other text sessions, so a user turn becomes an observation and may also produce extracted facts. Those extracted entities follow section 2.7.

### 3.8 Repair of mistyped entities

The store MUST provide a repair path for entities whose class conflicts with their role in assertions or source text. Repair creates a new record of the correct class, retargets the assertions to that id, and marks the mistyped record superseded with `alfred.supersededBy`. Repair MUST NOT change the class on the existing stable id.

After repair, ordinary retrieval MUST hide the superseded mistyped record on every leg: relationship recall, full text, the graph walk, and vectors. The correctly typed record is the one answers use. A historical question MAY still load the superseded record.

---

## 4. Indexes

SQLite holds the current revision of each record.

| Table | Contents |
| --- | --- |
| `records` | Id, type, name, times, search text, personal flag, entity class. A resolved `Entity` MUST have a known class. An invalid or unresolved entity MUST NOT be indexed as a resolved entity |
| `records_fts` | FTS5 over name and search text |
| `edges` | Harvested source, predicate, target |
| `temporal` | `valid_from`, `valid_until`, `learned_at`, `event_start`, `event_end` |
| `record_projects` | Record id and project id |
| `reminders` | Reminder time and status |
| `revisions` | Revision hashes and file paths |

Search text concatenates the name, body, schema name, description, URL, aliases, author, email, phone, and birth date. A birth date is also expanded to a month name and day. If `alfred.supersededBy` is set, the token `__alfred_superseded__` is added to the search text. Ordinary retrieval MUST exclude that row from full-text results, the graph walk, and vectors. The token alone is not the filter. The index MUST also carry a superseded flag that every leg can test.

Vectors live under `indexes/vectors/`. Each row stores the record id, revision, text hash, embedding, project ids, personal flag, and which embedding model produced it. A search skips rows from a different model.

The embedding model is chosen in settings and stored in `embedding-provider.json`. The default is OpenAI `text-embedding-3-small`. xAI uses model `v1`, with a `query:` or `passage:` prefix. The two models are different vector spaces. Switching models leaves the vector leg empty until the library is embedded again. Full-text search and the graph keep working. Local-only mode uses local embeddings.

---

## 5. How memories are retrieved

Retrieval reads the indexes and then loads the current revision of each winning record from disk.

### 5.1 Scope

| Chat scope | Records that can be returned |
| --- | --- |
| No scope, or global | The whole store |
| A project | That project, records tagged `all`, and personal facts |
| None | Records tagged `all` only |

A project chat also searches personal facts: the self entity and conversational facts.

### 5.2 The legs

These run for one query.

1. **Relationship recall.** A pattern match looks for employer, supervisor, spouse, birthday, contact, and a coworker who shares a place. A first-person question can seed the user’s entity. The walk follows assertions linked to that entity and scores the assertion and the other end. A question whose relation is outside that pattern list still gets a short slice of facts linked to the user. Superseded records are skipped on this walk. The self entity is cached for the process. A cold lookup scans up to 8,000 entity rows and reads each current revision until `isSelf` is found.

2. **Full text.** FTS5 ranks the query against search text. SQLite `bm25()` returns a smaller-is-better rank. The leg keeps record ids in that rank order. Search runs on a second connection and is unioned with a search on the main connection.

3. **Names and the graph.** Capitalized names in the query are looked up. Each candidate MUST carry its class. If the question or context indicates a place, `Place` records are preferred. If several classes share a name, the candidates stay separate. Lookup MUST NOT silently pick one class. Those ids, the top full-text ids, and the top relationship ids become seeds. The graph walks both directions for two hops. Neighbors are ranked and filtered to the chat scope. A question such as “Who was in Mexico City?” MUST be able to use the `Place` record and the people linked to it.

4. **Vectors.** The question is embedded with the active model before the SQLite reads. Cosine search returns the nearest records in that model’s space, inside the same scope. If the embedding key is missing, this leg is empty and the others still run.

The relationship walk, the full-text search, and the vector search start without waiting on each other. The graph walk waits for full-text ids because those ids are seeds.

### 5.3 Fusion

The four ranked lists are combined with reciprocal rank fusion. For a record at rank `r` in a list, that list adds `weight / (60 + r)`. Rank `r` starts at 1. Relationship hits use weight 4. The other lists use weight 1. A record found by more than one leg adds those contributions.

After fusion, small boosts are added for a matching source, such as YouTube or a document upload, and for a relative time window. The boosts are on the order of 0.002 to 0.005, so they reorder near ties. They do not replace the fused rank.

### 5.4 Time windows

A query is treated as a time window only when it contains `yesterday`, `today`, `this week`, `last week`, `past week`, `last month`, or `past month`. The window ends at now.

| Phrase | Start |
| --- | --- |
| `yesterday` | Now minus 36 hours |
| `today` | Now minus 24 hours |
| `this week`, `last week`, `past week` | Now minus 8 days |
| `last month`, `past month` | Now minus 32 days |

If the query also says posted, published, written, or came out, the window is compared with `valid_from`. Otherwise it is compared with `learned_at`. Records inside the window receive the small boost.

`before`, `after`, `during`, and a named event such as “the quality review” are not resolved to a timestamp. Event start, event end, and `validUntil` are stored and are not read by this path.

### 5.5 What comes back

Hits are sorted by fused score and cut to the caller’s limit. A talk turn asks for 10. `search_memory` asks for 16 by default and accepts at most 16. `@alfred/companion` search defaults to 5.

Each hit loads the current revision and formats a line of text: the label, the class when the hit is an entity, the fact or note, and source details such as the file or channel. A `Place` MUST be labeled as a place. The returned `relevance` is the fused score capped at 1. Ranking uses the score before that cap.

There is no confidence threshold. A weak hit can still be returned if it is inside the limit.

Ordinary retrieval MUST skip superseded records on every leg: relationship recall, full text, the graph walk, and vectors. A historical question MAY include them. Until the store enforces that filter, relationship recall is the only leg that skips them.

### 5.6 The prompt

When retrieval returns anything, the system prompt gets a block titled as retrieved long-term memory, separate from the recent conversation. Each line carries the id, source, provider, relevance, and the formatted text. The assembler does not truncate that block by character count. The limit on the retrieve call is the budget.

Persona files `SOUL.md`, `IDENTITY.md`, and `USER.md` are always included when present. They are not memory records and are not retrieved by this search.

---

## 6. What a caller can rely on

- The package files are the memory. Indexes can be rebuilt from them.
- A record id stays stable across corrections. The revision hash changes.
- `learnedAt`, valid time, and event time are different fields.
- An assertion’s meaning is its predicate plus its subject and object.
- Search combines words, meaning, names, graph neighbors, and structured relationships.
- A chat in a project sees that project, records marked for every chat, and personal facts.
- Vectors from one embedding model are not compared with vectors from the other.
- An entity’s identity is its class and its canonical name. The same name in two classes is two records.
- Lookup by name and class never returns a record of another class.
- A missing class stays unresolved. It is not stored as a `Person` or as a `Thing`.
- Canonical names compare equal after case, spacing, and trailing punctuation are normalized. An OCR variant stays a separate name until `possibleSameEntity` or a merge says otherwise.
- A merge cannot cross class. `possibleSameEntity` never collapses the two records by itself.
- An episode location, when set, points at a `Place`.
- Ordinary retrieval hides a superseded record on every leg.

Retrieval does not yet treat a named event as a time anchor, and it does not drop hits below a score threshold. The current store also does not yet hide superseded records from full text, the graph walk, or vectors.

---

## 7. Acceptance checks for entity class

These checks are required. A store that fails any of them does not meet this spec.

- Ingesting a document that mentions Mexico City creates or reuses a `Place`, even if a `Person` named Mexico City already exists.
- Looking up “Mexico City” as a `Place` never returns the `Person` record.
- An extractor that is unsure whether “Jordan” is a person or a place does not write a `Person` by default.
- Retrieval for “Who was in Mexico City?” can use the `Place` record and the people linked to it.
- A merge job cannot collapse a `Place` into a `Person` because the names match.
- “Mexico City” and “mexico city.” resolve to the same `Place`. “Mexico Gmy” does not become that Place unless a later pass establishes identity.
- An uncertain mention is stored as an unresolved `Observation`, not as an `Entity`.
- `possibleSameEntity` leaves both records in place and does not retarget assertions.
- Two assertions about “Mexico City” the Place and “Mexico City” the Person do not share an update key.
- After repair, ordinary retrieval returns the Place and does not return the superseded Person.
- An episode location points at a `Place`, or stays unset while the place mention is unresolved.

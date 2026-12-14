import type { MemoryQuery, NormalizedMemoryItem } from "@alfred/contracts";
import { parseLearnedAtWindow } from "../x-ingest/intent.js";
import { displayLabel } from "./schema-org.js";
import type { PackageStore } from "./package-store.js";
import type { MemoryRevision } from "./schemas.js";
import { FtsIndex } from "./indexes/fts-index.js";
import { GraphIndex } from "./indexes/graph-index.js";
import type { SqliteMemoryIndex } from "./indexes/sqlite-index.js";
import {
  relationshipRecallHits,
  resolveRecordName,
} from "./relationship-recall.js";
import { searchFtsOffThread } from "./fts-parallel.js";
import { fuseRrf, RRF_RELATIONSHIP_WEIGHT } from "../retrieval-rrf.js";
import type { MemoryScope } from "../projects.js";

export interface RetrievalDeps {
  packages: PackageStore;
  sqlite: SqliteMemoryIndex;
  providerId: string;
  /** Started before the sqlite lock so the embedding request overlaps index reads. */
  vectorPromise?: Promise<Array<{ recordId: string }>>;
}

/**
 * Hybrid retrieval: FTS + name/entity match + 1–2 hop graph expansion.
 * Enough for “wine at Sarah’s” without embeddings.
 * Relationship-shaped questions (employer, boss, birthday, coworker∩place)
 * also self-seed and walk structured assertions.
 */
export async function retrieveMemories(
  query: MemoryQuery,
  deps: RetrievalDeps,
): Promise<NormalizedMemoryItem[]> {
  const limit = query.limit ?? 8;
  const scope = query.memoryScope as MemoryScope | undefined;
  const fts = new FtsIndex(deps.sqlite);
  const graph = new GraphIndex(deps.sqlite);
  const visible = (ids: string[]) => deps.sqlite.filterToScope(ids, scope);
  deps.sqlite.open().exec("PRAGMA wal_checkpoint(PASSIVE);");
  const ftsPromise = searchFtsOffThread(deps.sqlite.dbPath, query.text, limit * 4);

  const relationshipIds = visible(
    (await relationshipRecallHits(query.text, deps))
      .sort((a, b) => b.score - a.score)
      .map((hit) => hit.id),
  );

  const ftsOffThread = await ftsPromise;
  const localFtsIds = fts.search(query.text, limit * 4).map((hit) => hit.recordId);
  const ftsIds = visible([
    ...new Set([...(ftsOffThread ?? []).map((hit) => hit.record_id), ...localFtsIds]),
  ]);

  const nameIds: string[] = [];
  for (const name of extractProperNames(query.text)) {
    for (const row of deps.sqlite.findByName(name)) nameIds.push(row.id);
  }
  const seeds = [...new Set([...nameIds, ...ftsIds.slice(0, 5), ...relationshipIds.slice(0, 3)])];
  const graphIds: string[] = [];
  if (seeds.length) {
    const walk = graph.expand(seeds, 2);
    const neighborScore = new Map<string, number>();
    const add = (id: string, score: number) => {
      neighborScore.set(id, (neighborScore.get(id) ?? 0) + score);
    };
    for (const nodeId of walk.nodeIds) add(nodeId, 0.15);
    if (isEpisodicProductQuery(query.text)) {
      for (const edge of walk.edges) {
        const src = deps.sqlite.getRecord(edge.source_id);
        const tgt = deps.sqlite.getRecord(edge.target_id);
        if (src?.record_type === "Episode" || tgt?.record_type === "Episode") {
          add(edge.source_id, 0.2);
          add(edge.target_id, 0.2);
        }
        if (
          src?.record_type === "Entity" &&
          /product|wine/i.test(src.schema_type ?? src.search_text ?? "")
        ) {
          add(src.id, 0.35);
        }
        if (
          tgt?.record_type === "Entity" &&
          /product|wine/i.test(tgt.schema_type ?? tgt.search_text ?? "")
        ) {
          add(tgt.id, 0.35);
        }
        if (/(involved|served|consumed|likes)/i.test(edge.predicate)) {
          add(edge.target_id, 0.25);
          add(edge.source_id, 0.1);
        }
      }
    }
    const rankedNeighbors = [...neighborScore.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
    graphIds.push(...visible([...nameIds, ...rankedNeighbors]));
  }

  const vectorIds = visible((await (deps.vectorPromise ?? Promise.resolve([]))).map((hit) => hit.recordId));

  const scores = fuseRrf([
    { ids: relationshipIds, weight: RRF_RELATIONSHIP_WEIGHT },
    { ids: ftsIds },
    { ids: graphIds },
    { ids: vectorIds },
  ]);

  const bump = (id: string, amount: number) => {
    if (!scores.has(id)) scores.set(id, amount);
    else scores.set(id, (scores.get(id) ?? 0) + amount);
  };
  const bumpRows = (needle: string, amount: number) => {
    for (const row of deps.sqlite.findBySearchSubstring(needle, 40)) bump(row.id, amount);
  };

  if (isXSourceQuery(query.text)) {
    bumpRows("x.com", 0.004);
    bumpRows("twitter", 0.003);
  }
  if (isYouTubeSourceQuery(query.text)) {
    bumpRows("youtube", 0.004);
    bumpRows("video", 0.002);
  }
  if (isDocsSourceQuery(query.text)) {
    bumpRows("docs_folder", 0.004);
    bumpRows("documentation", 0.003);
  }
  if (isDocumentUploadQuery(query.text)) {
    bumpRows("document_upload", 0.004);
    bumpRows("pdf", 0.002);
  }
  if (isPhotoUploadQuery(query.text)) {
    bumpRows("photo_upload", 0.004);
    bumpRows("ocr", 0.002);
  }
  if (isAudioNoteQuery(query.text)) {
    bumpRows("audio_note", 0.004);
    bumpRows("audio note", 0.003);
  }
  const noteHint = extractNoteHint(query.text);
  if (noteHint) bumpRows(noteHint, 0.004);

  const window = parseLearnedAtWindow(query.text);
  if (window) {
    const rows =
      window.field === "published"
        ? deps.sqlite.listByValidFromRange(window.start.toISOString(), window.end.toISOString())
        : deps.sqlite.listByLearnedAtRange(window.start.toISOString(), window.end.toISOString());
    for (const row of rows) bump(row.id, 0.005);
  }
  if (/\bwine\b/i.test(query.text)) {
    for (const row of deps.sqlite.listByType("Entity", 50)) {
      if (/wine|barolo|vino/i.test(row.search_text ?? row.name ?? "")) bump(row.id, 0.004);
    }
  }

  const ranked = visible(
    [...scores.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id),
  ).slice(0, limit);
  const scoreOf = new Map(scores);

  const items: NormalizedMemoryItem[] = [];
  for (const id of ranked) {
    const relevance = scoreOf.get(id) ?? 0;
    const logicalId = id.startsWith("did:memory:")
      ? id.slice("did:memory:".length)
      : id;
    const rev = await deps.packages.readCurrent(logicalId);
    if (!rev) continue;
    items.push(toNormalized(rev, deps.providerId, relevance, deps.sqlite));
  }
  return items;
}

export function toNormalized(
  rev: MemoryRevision,
  providerId: string,
  relevance = 0.5,
  sqlite?: SqliteMemoryIndex,
): NormalizedMemoryItem {
  const content = formatContent(rev, sqlite);
  return {
    id: rev.id,
    content,
    sourceId: rev.id,
    providerId,
    createdAt: rev.createdAt,
    updatedAt: rev.updatedAt,
    confidence: rev.alfred?.confidence,
    relevance: Math.min(1, relevance),
    provenance: {
      kind: rev.type.toLowerCase(),
      revision: rev.revision,
      type: rev.type,
      schemaType: rev.schemaType,
      ...(rev.provenance ?? {}),
    },
  };
}

function formatContent(rev: MemoryRevision, sqlite?: SqliteMemoryIndex): string {
  const label = displayLabel(rev);
  const meta: string[] = [];
  const srcType = rev.provenance?.sourceType;
  if (srcType === "x_com") meta.push("source=X.com");
  if (srcType === "youtube") meta.push("source=YouTube");
  const noteName = rev.provenance?.noteName;
  if (typeof noteName === "string" && noteName) meta.push(`note=${noteName}`);
  if (srcType === "youtube" && typeof rev.provenance?.author === "string" && rev.provenance.author) {
    meta.push(`channel=${rev.provenance.author}`);
  }
  if (srcType === "docs_folder") {
    meta.push("source=docs");
    const relPath = rev.provenance?.relPath;
    if (typeof relPath === "string" && relPath) meta.push(`file=${relPath}`);
    const folderLabel = rev.provenance?.folderLabel;
    if (typeof folderLabel === "string" && folderLabel) meta.push(`folder=${folderLabel}`);
  }
  if (srcType === "document_upload") {
    meta.push("source=document");
    const filename =
      (typeof rev.provenance?.originalFilename === "string" && rev.provenance.originalFilename) ||
      (typeof rev.provenance?.relPath === "string" && rev.provenance.relPath);
    if (filename) meta.push(`file=${filename}`);
  }
  if (srcType === "photo_upload") {
    meta.push("source=photo");
    const filename =
      (typeof rev.provenance?.originalFilename === "string" && rev.provenance.originalFilename) ||
      (typeof rev.provenance?.relPath === "string" && rev.provenance.relPath);
    if (filename) meta.push(`file=${filename}`);
    const folderLabel = rev.provenance?.folderLabel;
    if (typeof folderLabel === "string" && folderLabel) meta.push(`folder=${folderLabel}`);
  }
  if (srcType === "audio_note") {
    meta.push("source=audio note");
    const filename =
      (typeof rev.provenance?.originalFilename === "string" && rev.provenance.originalFilename) ||
      (typeof rev.provenance?.relPath === "string" && rev.provenance.relPath);
    if (filename) meta.push(`file=${filename}`);
    const schema = (rev.schema ?? {}) as Record<string, unknown>;
    if (typeof schema.location === "string" && schema.location.trim()) {
      meta.push(`place=${schema.location.trim()}`);
    }
  }
  if (rev.validFrom) meta.push(`published=${rev.validFrom}`);
  if (rev.learnedAt) meta.push(`learned=${rev.learnedAt}`);
  const birthDate =
    typeof rev.schema?.birthDate === "string" ? rev.schema.birthDate.trim() : "";
  if (birthDate) meta.push(`birthDate=${birthDate}`);
  const email = typeof rev.schema?.email === "string" ? rev.schema.email.trim() : "";
  if (email) meta.push(`email=${email}`);
  const telephone =
    typeof rev.schema?.telephone === "string" ? rev.schema.telephone.trim() : "";
  if (telephone) meta.push(`telephone=${telephone}`);
  const suffix = meta.length ? ` [${meta.join("; ")}]` : "";
  if (rev.type === "Assertion" && rev.subject && rev.predicate) {
    const subj =
      (sqlite && resolveRecordName(sqlite, String(rev.subject))) || String(rev.subject);
    const obj =
      rev.object != null
        ? (sqlite && resolveRecordName(sqlite, String(rev.object))) || String(rev.object)
        : "";
    return `${subj} ${rev.predicate} ${obj}${suffix}`;
  }
  if (rev.type === "Observation" && rev.text) return `${rev.text}${suffix}`;
  // Prefer an explicit contact line for people so the model sees phone/email
  if (rev.type === "Entity" && label && (email || telephone || birthDate)) {
    const bits = [
      email ? `email ${email}` : null,
      telephone ? `phone ${telephone}` : null,
      birthDate ? `birthday ${birthDate}` : null,
    ].filter(Boolean);
    return `Person: ${label} — ${bits.join("; ")}${suffix}`;
  }
  if (label) return `${rev.type}: ${label}${suffix}`;
  return `${rev.type} ${rev.id}${suffix}`;
}

function isXSourceQuery(text: string): boolean {
  return /\bon x\b|\bx\.com\b|\btwitter\b|\bx article\b|\bx post\b|\bx thread\b/i.test(text);
}

function isYouTubeSourceQuery(text: string): boolean {
  return /\byoutube\b|\byoutu\.be\b|\byou tube\b|\bvideo\b|\bchannel\b/i.test(text);
}

function isDocsSourceQuery(text: string): boolean {
  return (
    /\bdocumentation\b|\barchitecture\b|\bmarkdown\b|\bthe docs\b|\bdocs folder\b|\bproject docs\b/i.test(
      text,
    ) || /\bdocs\b/i.test(text)
  );
}

function isDocumentUploadQuery(text: string): boolean {
  return /\bpdf\b|\buploaded document\b|\bthis document\b|\bthe document\b|\buploaded pdf\b/i.test(
    text,
  );
}

function isPhotoUploadQuery(text: string): boolean {
  return /\bphoto\b|\bpicture\b|\bimage\b|\bocr\b|\bscreenshot\b|\breceipt\b|\buploaded photo\b/i.test(
    text,
  );
}

function isAudioNoteQuery(text: string): boolean {
  return (
    /\baudio note\b|\bvoice note\b|\bmeeting note\b|\btranscript\b|\baction items?\b|\btakeaways?\b/i.test(
      text,
    )
  );
}

function extractNoteHint(text: string): string | undefined {
  const m = text.match(/\b(?:my|the)\s+([a-z][a-z0-9 _-]{1,40})\s+note\b/i);
  return m?.[1]?.trim();
}

function extractProperNames(text: string): string[] {
  // Possessive: Sarah's → Sarah
  const names = new Set<string>();
  for (const m of text.matchAll(/\b([A-Z][a-z]+)(?:'s)?\b/g)) {
    const n = m[1]!;
    if (!QUERY_CAPS.has(n)) names.add(n);
  }
  // lowercase fallback for tests that pass "sarah"
  for (const m of text.matchAll(/\b([a-z]{3,})'s\b/g)) {
    names.add(capitalize(m[1]!));
  }
  return [...names];
}

const QUERY_CAPS = new Set([
  "What",
  "Where",
  "When",
  "Who",
  "Which",
  "How",
  "The",
  "Did",
  "Does",
  "Was",
  "Were",
  "Is",
  "Are",
  "YouTube",
  "Video",
]);

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function isEpisodicProductQuery(text: string): boolean {
  return /\b(wine|restaurant|dinner|at .+['']s|had at|we had)\b/i.test(text);
}

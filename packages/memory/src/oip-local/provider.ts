import type {
  CanonicalMemoryRecord,
  MemoryProvider,
  MemoryProviderManifest,
  MemoryQuery,
  MemoryRetrievalResult,
  MemoryTurnCommit,
  NormalizedMemoryItem,
} from "@alfred/contracts";
import { access, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { ArtifactStore } from "./artifact-store.js";
import { resolveDref, type DrefLookup } from "./dref.js";
import type { TaggedHash } from "./hashing.js";
import { parseMemoryRef } from "./ids.js";
import { verifyStore, type IntegrityReport } from "./integrity.js";
import { GraphIndex } from "./indexes/graph-index.js";
import { SqliteMemoryIndex, type ReminderRow } from "./indexes/sqlite-index.js";
import { FileVectorIndex } from "./indexes/file-vector-index.js";
import { NoopVectorIndex, type VectorIndex } from "./indexes/vector-index.js";
import { PackageStore } from "./package-store.js";
import { defaultOipMemoryRoot } from "./paths.js";
import { retrieveMemories, toNormalized } from "./retrieval.js";
import { embedQuery } from "../embeddings/embed.js";
import { ambientProjectMembership, normalizeMemoryScope } from "../projects.js";
import type { MemoryRevision } from "./schemas.js";

export interface DueReminder {
  recordId: string;
  logicalId: string;
  revision: MemoryRevision;
  remindAt: string | null;
  reminderStatus: string | null;
  reminderReason: string | null;
  reminderTimezone: string | null;
  reminderSnoozedUntil: string | null;
  recordName: string | null;
}

export const OIP_LOCAL_MEMORY_PROVIDER_ID = "memory.oip-local";

export class OipLocalMemoryProvider implements MemoryProvider {
  readonly manifest: MemoryProviderManifest;
  readonly packages: PackageStore;
  readonly artifacts: ArtifactStore;
  readonly sqlite: SqliteMemoryIndex;
  readonly vectors: VectorIndex;
  readonly fileVectors: FileVectorIndex;

  private ready = false;
  /** Serializes rebuild / retrieve / commit against node:sqlite DatabaseSync. */
  private opChain: Promise<void> = Promise.resolve();
  /** Re-entrancy depth for nested exclusive calls on the same async turn. */
  private opDepth = 0;

  constructor(
    readonly rootDir: string,
    id = OIP_LOCAL_MEMORY_PROVIDER_ID,
    vectors?: VectorIndex,
  ) {
    this.manifest = {
      id,
      displayName: "OIP Local Memory",
      version: "0.1.0",
      capabilities: [
        "retrieve",
        "commit_turn",
        "inspect",
        "edit",
        "delete",
        "import_canonical",
        "export_canonical",
        "file_backed",
        "episodic",
        "temporal_graph",
      ],
    };
    this.packages = new PackageStore(rootDir);
    this.artifacts = new ArtifactStore(rootDir);
    this.sqlite = new SqliteMemoryIndex(rootDir);
    this.vectors = vectors ?? new NoopVectorIndex();
    this.fileVectors = new FileVectorIndex(rootDir);
  }

  get path(): string {
    return this.rootDir;
  }

  static forProfile(profileId: string): OipLocalMemoryProvider {
    return new OipLocalMemoryProvider(defaultOipMemoryRoot(profileId));
  }

  /**
   * Run sqlite-touching work exclusively. Nested calls from the same exclusive
   * turn are allowed (commitTurn → writeConversationalMemory → rebuildIndexes).
   * Concurrent callers queue so rebuild cannot close the DB under another op.
   */
  private runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (this.opDepth > 0) {
      this.opDepth += 1;
      return (async () => {
        try {
          return await fn();
        } finally {
          this.opDepth -= 1;
        }
      })();
    }

    const queuedAt = Date.now();
    const run = this.opChain.then(async () => {
      const waited = Date.now() - queuedAt;
      if (waited > 500) console.warn(`[oip] exclusive queue waited ${waited}ms`);
      this.opDepth = 1;
      const started = Date.now();
      try {
        return await fn();
      } finally {
        const took = Date.now() - started;
        if (took > 500) console.warn(`[oip] exclusive op took ${took}ms`);
        this.opDepth = 0;
      }
    });
    this.opChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async ensureReadyUnlocked(): Promise<void> {
    if (this.ready) return;
    await this.packages.ensureRoot();
    // Open sqlite (create empty schema); rebuild if no records but packages exist
    this.sqlite.open();
    await this.backfillMembershipOnce();
    const ids = await this.packages.listLogicalIds();
    if (ids.length) {
      const sample = this.sqlite.listByType("Entity", 1);
      const any = this.sqlite.listByType("Episode", 1);
      if (!sample.length && !any.length && !this.sqlite.listByType("Observation", 1).length) {
        await this.rebuildIndexesUnlocked();
      }
    }
    this.ready = true;
  }

  private async backfillMembershipOnce(): Promise<void> {
    const marker = path.join(this.rootDir, "indexes", "membership-v1");
    try {
      await access(marker);
      return;
    } catch {
      /* first run after project membership shipped */
    }
    const ids = await this.packages.listLogicalIds();
    for (const logicalId of ids) {
      const rev = await this.packages.readCurrent(logicalId);
      if (rev) this.sqlite.applyMembership(rev);
    }
    await mkdir(path.dirname(marker), { recursive: true });
    await writeFile(marker, `${new Date().toISOString()}\n`, "utf8");
  }

  private async ensureReady(): Promise<void> {
    if (this.ready) return;
    await this.runExclusive(() => this.ensureReadyUnlocked());
  }

  drefLookup(): DrefLookup {
    return {
      getCurrent: (logicalId) => this.packages.readCurrent(logicalId),
      getRevision: (logicalId, revision) => this.packages.readRevision(logicalId, revision),
    };
  }

  async resolveRef(ref: string): Promise<MemoryRevision | null> {
    await this.ensureReady();
    return resolveDref(ref, this.drefLookup());
  }

  async verify(): Promise<IntegrityReport> {
    await this.ensureReady();
    return verifyStore(this.packages, this.artifacts);
  }

  private async rebuildIndexesUnlocked(): Promise<void> {
    await this.packages.ensureRoot();
    await this.sqlite.rebuild(this.packages, this.artifacts);
    this.ready = true;
  }

  private indexRevisionUnlocked(rev: MemoryRevision): void {
    this.sqlite.open();
    this.sqlite.indexRevision(rev, this.packages);
  }

  /** Index one revision without a full DB wipe (safe under concurrent writers). */
  async indexRevision(rev: MemoryRevision): Promise<void> {
    await this.runExclusive(async () => {
      await this.ensureReadyUnlocked();
      this.indexRevisionUnlocked(rev);
    });
  }

  /**
   * Upsert any packages that exist on disk but are missing from sqlite.
   * Prefer this over full rebuild when the index has fallen behind.
   */
  async syncMissingIndexes(opts: { limit?: number } = {}): Promise<{ scanned: number; indexed: number }> {
    return this.runExclusive(async () => {
      await this.ensureReadyUnlocked();
      const ids = await this.packages.listLogicalIds();
      let indexed = 0;
      const limit = opts.limit ?? ids.length;
      for (const logicalId of ids) {
        if (indexed >= limit) break;
        const did = logicalId.startsWith("did:memory:") ? logicalId : `did:memory:${logicalId}`;
        if (this.sqlite.getRecord(did) || this.sqlite.getRecord(logicalId)) continue;
        const rev = await this.packages.readCurrent(logicalId);
        if (!rev) continue;
        this.indexRevisionUnlocked(rev);
        indexed += 1;
      }
      return { scanned: ids.length, indexed };
    });
  }

  async rebuildIndexes(): Promise<void> {
    await this.runExclusive(() => this.rebuildIndexesUnlocked());
  }

  /** Serialize sqlite/package work so graph reads cannot race a writer. */
  async withExclusive<T>(fn: () => Promise<T>): Promise<T> {
    return this.runExclusive(async () => {
      await this.ensureReadyUnlocked();
      return fn();
    });
  }

  async createRecord(
    type: MemoryRevision["type"],
    body: Parameters<PackageStore["createPackage"]>[0]["body"],
    logicalId?: string,
    opts?: { reindex?: boolean },
  ): Promise<MemoryRevision> {
    return this.runExclusive(async () => {
      await this.ensureReadyUnlocked();
      const record = await this.packages.createPackage({
        type,
        body: withAmbientProjects(body),
        logicalId,
      });
      if (opts?.reindex !== false) this.indexRevisionUnlocked(record);
      return record;
    });
  }

  async updateRecord(
    didOrLogicalId: string,
    patch: Partial<MemoryRevision>,
    opts?: { reindex?: boolean },
  ): Promise<MemoryRevision> {
    return this.runExclusive(async () => {
      await this.ensureReadyUnlocked();
      const record = await this.packages.appendRevision(didOrLogicalId, withAmbientProjects(patch));
      if (opts?.reindex !== false) this.indexRevisionUnlocked(record);
      return record;
    });
  }

  async retrieve(query: MemoryQuery): Promise<MemoryRetrievalResult> {
    const vectorPromise = this.vectorHitsFor(query);
    return this.runExclusive(async () => {
      await this.ensureReadyUnlocked();
      const items = await retrieveMemories(
        { ...query, memoryScope: normalizeMemoryScope(query.memoryScope) },
        {
          packages: this.packages,
          sqlite: this.sqlite,
          providerId: this.manifest.id,
          vectorPromise,
        },
      );
      return {
        items,
        providerId: this.manifest.id,
        retrievedAt: new Date().toISOString(),
      };
    });
  }

  /** Embed the question outside the sqlite critical section's first await when the caller starts this first. */
  private async vectorHitsFor(query: MemoryQuery): Promise<Array<{ recordId: string }>> {
    const embedded = await embedQuery(this.rootDir, query.text);
    if (!embedded) return [];
    const scope = normalizeMemoryScope(query.memoryScope);
    const hits = await this.fileVectors.search(embedded.embedding, Math.max(16, (query.limit ?? 8) * 4), {
      provider: embedded.provider,
      scope,
    });
    return hits;
  }

  async commitTurn(commit: MemoryTurnCommit): Promise<void> {
    // Assistant turns are no-ops — skip the exclusive queue.
    if (commit.role === "assistant") return;

    await this.runExclusive(async () => {
      await this.ensureReadyUnlocked();
      const now = new Date().toISOString();

      // Do not store assistant replies as graph memories — they polluted the graph as
      // "assistant turn" nodes. User turns stay as episodic Observations for provenance.
      const chatScope = normalizeMemoryScope(commit.metadata?.memoryScope);
      const observation = await this.packages.createPackage({
        type: "Observation",
        now,
        body: {
          text: commit.text,
          observedAt: now,
          schema: {
            "@type": "CreativeWork",
            text: commit.text,
            name: "user turn",
          },
          schemaType: "https://schema.org/CreativeWork",
          alfred: {
            visibility: "private",
            confidence: 1,
            assertionType: "explicit",
            ...(chatScope?.projectId
              ? { scope: "project", projectIds: [chatScope.projectId] }
              : {}),
          },
          provenance: {
            sourceType: "conversation_turn",
            learnedAt: now,
            speaker: "user",
            extractionMethod: "commitTurn",
          },
          drefs: {
            session: commit.sessionId,
          },
        },
      });
      // Incremental index — never full-rebuild on every turn (that races and drops memories).
      this.indexRevisionUnlocked(observation);

      const { extractConversationalMemory, writeConversationalMemory } =
        await import("../conversation-memory.js");
      const extracted = extractConversationalMemory(commit.text);
      const hasStructured =
        (extracted.entities?.length ?? 0) > 0 ||
        (extracted.assertions?.length ?? 0) > 0 ||
        (extracted.notes?.length ?? 0) > 0;

      if (hasStructured) {
        await writeConversationalMemory(this, extracted, {
          sessionId: commit.sessionId,
        });
      }
    });
  }

  async inspect(limit = 100): Promise<NormalizedMemoryItem[]> {
    await this.ensureReady();
    const items: NormalizedMemoryItem[] = [];
    for await (const rev of this.packages.iterateCurrentRevisions()) {
      items.push(toNormalized(rev, this.manifest.id, 1));
      if (items.length >= limit) break;
    }
    return items.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  }

  async edit(id: string, content: string): Promise<void> {
    await this.runExclusive(async () => {
      await this.ensureReadyUnlocked();
      const parsed = parseMemoryRef(id.startsWith("did:memory:") ? id : `did:memory:${id}`);
      const current = await this.packages.readCurrent(parsed.logicalId);
      if (!current) throw new Error(`Memory package not found: ${id}`);
      const updated = await this.packages.appendRevision(parsed.logicalId, {
        text: content,
        name: current.type === "Entity" ? content : current.name,
        schema: {
          ...(current.schema ?? {}),
          ...(current.type === "Entity" ? { name: content } : { text: content }),
        },
      });
      this.indexRevisionUnlocked(updated);
    });
  }

  async delete(id: string): Promise<void> {
    await this.runExclusive(async () => {
      await this.ensureReadyUnlocked();
      const parsed = parseMemoryRef(id.startsWith("did:memory:") ? id : `did:memory:${id}`);
      await this.packages.deletePackage(parsed.logicalId);
      this.sqlite.removeLogicalId(parsed.logicalId);
    });
  }

  async exportCanonical(): Promise<CanonicalMemoryRecord[]> {
    await this.ensureReady();
    const out: CanonicalMemoryRecord[] = [];
    for await (const rev of this.packages.iterateCurrentRevisions()) {
      out.push({
        id: rev.id,
        content: JSON.stringify(rev),
        createdAt: rev.createdAt,
        metadata: {
          kind: rev.type.toLowerCase(),
          type: rev.type,
          revision: rev.revision,
          providerId: this.manifest.id,
        },
      });
    }
    return out;
  }

  async importCanonical(records: CanonicalMemoryRecord[]): Promise<void> {
    await this.runExclusive(async () => {
      await this.ensureReadyUnlocked();
      for (const r of records) {
        let rev: MemoryRevision | null = null;
        try {
          rev = JSON.parse(r.content) as MemoryRevision;
        } catch {
          continue;
        }
        if (!rev?.id || !rev.type) continue;
        const logicalId = rev.id.replace(/^did:memory:/, "").split("#")[0]!;
        const existing = await this.packages.readCurrent(logicalId);
        if (existing) {
          await this.packages.appendRevision(logicalId, rev);
        } else {
          const { id: _id, revision: _r, previousRevision: _p, type, createdAt, updatedAt, ...body } =
            rev;
          await this.packages.createPackage({
            type,
            logicalId,
            body: {
              ...body,
              createdAt: createdAt ?? r.createdAt,
              updatedAt: updatedAt ?? createdAt,
            },
          });
        }
      }
      await this.rebuildIndexesUnlocked();
    });
  }

  /** Convenience for graph traversal tests / CLI. */
  graph(): GraphIndex {
    this.sqlite.open();
    return new GraphIndex(this.sqlite);
  }

  /**
   * Due-or-overdue reminders for Daily Brief.
   * `windowEnd` defaults to end of the given local calendar date (or today in timezone).
   */
  async listDue(opts: {
    date?: string;
    timezone?: string;
    windowEnd?: string;
    now?: Date;
    limit?: number;
  } = {}): Promise<DueReminder[]> {
    return this.runExclusive(async () => {
      await this.ensureReadyUnlocked();
      const timezone = opts.timezone ?? "America/Los_Angeles";
      const windowEnd =
        opts.windowEnd ??
        endOfLocalDateIso(opts.date ?? localDateKey(opts.now ?? new Date(), timezone), timezone);
      const rows = this.sqlite.listDue({
        windowEnd,
        limit: opts.limit,
      });
      const out: DueReminder[] = [];
      for (const row of rows) {
        const hydrated = await this.hydrateReminderRow(row);
        if (hydrated) out.push(hydrated);
      }
      return out;
    });
  }

  async markReminderSurfaced(recordId: string): Promise<MemoryRevision> {
    await this.ensureReady();
    const now = new Date().toISOString();
    return this.updateRecord(recordId, {
      reminderStatus: "surfaced",
      reminderLastSurfacedAt: now,
    });
  }

  private async hydrateReminderRow(row: ReminderRow): Promise<DueReminder | null> {
    const logicalId =
      row.logical_id ??
      row.record_id.replace(/^did:memory:/, "").split("#")[0]!;
    const revision = await this.packages.readCurrent(logicalId);
    if (!revision) return null;
    return {
      recordId: revision.id,
      logicalId,
      revision,
      remindAt: row.remind_at,
      reminderStatus: row.reminder_status,
      reminderReason: row.reminder_reason,
      reminderTimezone: row.reminder_timezone,
      reminderSnoozedUntil: row.reminder_snoozed_until,
      recordName: row.record_name ?? revision.name ?? null,
    };
  }

  async putArtifactBytes(
    bytes: Buffer,
    opts: {
      mimeType?: string;
      originalFilename?: string;
      name?: string;
      reindex?: boolean;
    } = {},
  ): Promise<MemoryRevision> {
    await this.ensureReady();
    const stored = await this.artifacts.putBytes(bytes, opts);
    return this.createRecord(
      "Artifact",
      {
        name: opts.name ?? opts.originalFilename ?? stored.contentHash,
        contentHash: stored.contentHash,
        mimeType: stored.mimeType,
        byteSize: stored.byteSize,
        originalFilename: stored.originalFilename,
        storedAt: stored.storedAt,
        ingestedAt: new Date().toISOString(),
        schemaType: "https://schema.org/MediaObject",
        schema: {
          "@type": "MediaObject",
          name: opts.name ?? opts.originalFilename,
          contentSize: String(stored.byteSize),
          encodingFormat: stored.mimeType,
        },
        alfred: { visibility: "private", confidence: 1 },
        provenance: { sourceType: "artifact_ingest", learnedAt: new Date().toISOString() },
      },
      undefined,
      { reindex: opts.reindex },
    );
  }
}


export function createOipLocalProvider(profileId = "profile.default"): OipLocalMemoryProvider {
  return OipLocalMemoryProvider.forProfile(profileId);
}

function withAmbientProjects<T>(body: T): T {
  const ambient = ambientProjectMembership();
  if (!ambient || !body || typeof body !== "object") return body;
  const record = body as T & { alfred?: { projectIds?: unknown } };
  if (Array.isArray(record.alfred?.projectIds)) return body;
  return { ...record, alfred: { ...(record.alfred ?? {}), ...ambient } } as T;
}

export type { TaggedHash };

/** YYYY-MM-DD in the given IANA timezone. */
export function localDateKey(now: Date, timezone: string): string {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return fmt.format(now);
}

/** End of a local calendar date as a comparable UTC ISO string. */
export function endOfLocalDateIso(dateKey: string, timezone: string): string {
  // Interpret dateKey 23:59:59.999 in timezone → UTC ISO via iterative offset estimate.
  const probe = new Date(`${dateKey}T12:00:00.000Z`);
  const localParts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(probe);
  const get = (type: string) => localParts.find((p) => p.type === type)?.value ?? "00";
  const localAsUtc = Date.UTC(
    Number(get("year")),
    Number(get("month")) - 1,
    Number(get("day")),
    Number(get("hour")),
    Number(get("minute")),
    Number(get("second")),
  );
  const offsetMs = localAsUtc - probe.getTime();
  // Want local 23:59:59.999 on dateKey
  const targetLocalUtcGuess = Date.parse(`${dateKey}T23:59:59.999Z`) - offsetMs;
  return new Date(targetLocalUtcGuess).toISOString();
}

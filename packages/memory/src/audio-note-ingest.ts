import {
  defaultOipMemoryRoot,
  OIP_LOCAL_MEMORY_PROVIDER_ID,
  OipLocalMemoryProvider,
} from "./oip-local/index.js";
import { hashBytes } from "./oip-local/hashing.js";
import { SCHEMA_ORG } from "./oip-local/schema-org.js";
import type { MemoryRevision } from "./oip-local/schemas.js";
import { photoMimeFromFilename, type PhotoAnalysis } from "./photo-analyze.js";
import { embedPassage } from "./embeddings/embed.js";
import { CHUNK_ANALYSIS_CONCURRENCY, mapPool } from "./pool.js";
import { ambientProjectMembership, runWithProjectIds } from "./projects.js";

export const AUDIO_NOTE_TEMPLATES = ["meeting", "brainstorm", "checkin", "freeform"] as const;
export type AudioNoteTemplate = (typeof AUDIO_NOTE_TEMPLATES)[number];

export interface AudioNoteActionItem {
  text: string;
  assignee?: string;
  dueDate?: string;
}

export interface AudioNoteMetadata {
  summary: string;
  takeaways: string[];
  nextSteps: AudioNoteActionItem[];
  openQuestions: string[];
  attendees: string[];
  template: AudioNoteTemplate;
  location?: string;
}

export type AudioNoteProcessingStatus = "processing" | "completed" | "failed";
export type AudioNotePhotoAnalysisStatus = "pending" | "completed" | "failed";

export interface AudioNotePhotoAnalysis {
  summary: string;
  fullText: string;
  handwrittenNotes: PhotoAnalysis["handwrittenNotes"];
  names: string[];
  dates: string[];
  places: string[];
  objects: string[];
  documentType?: string;
  backend?: string;
  model?: string;
}

export interface AudioNotePhoto {
  id: string;
  artifactId: string;
  fileEntityId: string | null;
  filename: string;
  mimeType: string;
  offsetSeconds: number;
  capturedAt: string;
  analysisStatus: AudioNotePhotoAnalysisStatus;
  analysis?: AudioNotePhotoAnalysis;
  analysisError?: string;
  sourceVideoId?: string;
}

export interface AudioNoteVideo {
  id: string;
  artifactId: string;
  fileEntityId: string | null;
  filename: string;
  mimeType: string;
  offsetSeconds: number;
  durationSeconds: number;
  audioFileOffsetSeconds: number;
  capturedAt: string;
  posterPhotoId?: string;
}

/** A spoken aside with Alfred, captured while a live note was paused. */
export interface AudioNoteAside {
  id: string;
  offsetSeconds: number;
  audioFileOffsetSeconds: number;
  durationSeconds: number;
  transcript: string;
}

export interface AudioNoteIngestResult {
  mode: "audio_note";
  providerId: string;
  filename: string;
  artifactId: string;
  fileEntityId: string;
  episodeId: string;
  created: {
    entities: number;
    episodes: number;
    assertions: number;
    observations: number;
    notes: number;
  };
  root: string;
  errors: string[];
}

const TRANSCRIPT_CHUNK_CHARS = 2200;

function audioNoteProvenance(opts: {
  filename: string;
  contentHash: string;
  learnedAt: string;
  noteName: string;
  extractionMethod: string;
}): Record<string, unknown> {
  return {
    sourceType: "audio_note",
    extractionMethod: opts.extractionMethod,
    originalFilename: opts.filename,
    relPath: opts.filename,
    contentHash: opts.contentHash,
    learnedAt: opts.learnedAt,
    noteName: opts.noteName,
  };
}

export function isAudioNoteFilename(filename: string): boolean {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  return (
    ext === "m4a" ||
    ext === "aac" ||
    ext === "mp3" ||
    ext === "wav" ||
    ext === "webm" ||
    ext === "ogg" ||
    ext === "flac" ||
    ext === "caf"
  );
}

export function audioMimeFromFilename(filename: string, fallback?: string): string {
  if (fallback && fallback.startsWith("audio/")) return fallback;
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (ext === "m4a" || ext === "aac") return "audio/mp4";
  if (ext === "mp3") return "audio/mpeg";
  if (ext === "wav") return "audio/wav";
  if (ext === "webm") return "audio/webm";
  if (ext === "ogg") return "audio/ogg";
  if (ext === "flac") return "audio/flac";
  if (ext === "caf") return "audio/x-caf";
  return fallback?.trim() || "audio/mp4";
}

export function videoMimeFromFilename(filename: string, fallback?: string): string {
  if (fallback && fallback.startsWith("video/")) return fallback;
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (ext === "mp4" || ext === "m4v") return "video/mp4";
  if (ext === "mov") return "video/quicktime";
  if (ext === "webm") return "video/webm";
  if (ext === "avi") return "video/x-msvideo";
  return fallback?.trim() || "video/mp4";
}

export async function upsertAudioNoteFolderEntity(
  provider: OipLocalMemoryProvider,
  label: string,
  learnedAt: string,
): Promise<MemoryRevision> {
  const name = label.trim();
  const body = {
    name,
    text: name,
    schemaType: SCHEMA_ORG.Collection,
    schema: { "@type": "Collection", name },
    alfred: { entityClass: "audio_note_folder", visibility: "private" as const, confidence: 1 },
    learnedAt,
    provenance: {
      sourceType: "audio_note",
      extractionMethod: "audio_note_folder",
      folderLabel: name,
      learnedAt,
    },
  };
  const named = provider.sqlite.findByName(name, "Entity");
  const hit = named.find((r) =>
    /audio_note_folder|docs_folder|photo_album|collection/i.test(`${r.schema_type ?? ""} ${r.search_text ?? ""}`),
  );
  if (hit) {
    const current = await provider.packages.readCurrent(hit.logical_id);
    if (current) return current;
  }
  return provider.createRecord("Entity", body);
}

export function emptyAudioNoteMetadata(template: AudioNoteTemplate = "freeform"): AudioNoteMetadata {
  return {
    summary: "",
    takeaways: [],
    nextSteps: [],
    openQuestions: [],
    attendees: [],
    template,
    location: undefined,
  };
}

export function chunkTranscript(text: string): Array<{ key: string; title: string; text: string }> {
  const cleaned = text.replace(/\u0000/g, "").trim();
  if (!cleaned) return [];
  const paragraphs = cleaned.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const pieces: string[] = [];
  let buf = "";
  const pushBuf = () => {
    const next = buf.trim();
    if (next) pieces.push(next);
    buf = "";
  };
  for (const para of paragraphs.length ? paragraphs : [cleaned]) {
    if (!buf) {
      buf = para;
      continue;
    }
    if (`${buf}\n\n${para}`.length <= TRANSCRIPT_CHUNK_CHARS) {
      buf = `${buf}\n\n${para}`;
    } else {
      pushBuf();
      buf = para;
    }
  }
  pushBuf();

  const oversized: string[] = [];
  for (const piece of pieces) {
    if (piece.length <= TRANSCRIPT_CHUNK_CHARS) {
      oversized.push(piece);
      continue;
    }
    for (let i = 0; i < piece.length; i += TRANSCRIPT_CHUNK_CHARS) {
      oversized.push(piece.slice(i, i + TRANSCRIPT_CHUNK_CHARS).trim());
    }
  }

  return oversized
    .filter(Boolean)
    .map((chunk, index) => ({
      key: `transcript-${index + 1}`,
      title: oversized.length === 1 ? "Transcript" : `Transcript (${index + 1})`,
      text: chunk,
    }));
}

function providerFor(opts: {
  profileId?: string;
  providerId?: string;
  provider?: OipLocalMemoryProvider;
}): {
  provider: OipLocalMemoryProvider;
  profileId: string;
  providerId: string;
  root: string;
} {
  const profileId = opts.profileId ?? process.env.ALFRED_PROFILE_ID ?? "profile.default";
  const providerId =
    opts.providerId ?? process.env.ALFRED_MEMORY_PROVIDER_ID ?? OIP_LOCAL_MEMORY_PROVIDER_ID;
  if (providerId !== OIP_LOCAL_MEMORY_PROVIDER_ID && providerId !== "memory.oip-local") {
    throw new Error("Audio note ingest requires the local OIP memory provider");
  }
  if (opts.provider) {
    return { provider: opts.provider, profileId, providerId, root: opts.provider.rootDir };
  }
  const root = defaultOipMemoryRoot(profileId);
  return { provider: new OipLocalMemoryProvider(root), profileId, providerId, root };
}

function episodeSchema(opts: {
  title: string;
  metadata: AudioNoteMetadata;
  transcript: string;
  processingStatus: AudioNoteProcessingStatus;
  filename: string;
  mimeType: string;
  durationSeconds?: number;
  photos?: AudioNotePhoto[];
  videos?: AudioNoteVideo[];
  expectedVideos?: number;
  expectedAsides?: number;
  asides?: AudioNoteAside[];
  videoAudioStitched?: boolean;
  expandedSummary?: string;
  expandedTakeaways?: string[];
}): Record<string, unknown> {
  return {
    "@type": "Event",
    name: opts.title,
    description: opts.metadata.summary,
    takeaways: opts.metadata.takeaways,
    nextSteps: opts.metadata.nextSteps,
    openQuestions: opts.metadata.openQuestions,
    attendees: opts.metadata.attendees,
    template: opts.metadata.template,
    ...(opts.metadata.location ? { location: opts.metadata.location } : {}),
    transcript: opts.transcript,
    processingStatus: opts.processingStatus,
    encodingFormat: opts.mimeType,
    originalFilename: opts.filename,
    ...(opts.durationSeconds != null ? { durationSeconds: opts.durationSeconds } : {}),
    ...(opts.photos?.length ? { photos: opts.photos } : {}),
    ...(opts.videos?.length ? { videos: opts.videos } : {}),
    ...(opts.expectedVideos && opts.expectedVideos > 0 ? { expectedVideos: opts.expectedVideos } : {}),
    ...(opts.expectedAsides && opts.expectedAsides > 0 ? { expectedAsides: opts.expectedAsides } : {}),
    ...(opts.asides?.length ? { asides: opts.asides } : {}),
    ...(opts.videoAudioStitched ? { videoAudioStitched: true } : {}),
    ...(opts.expandedSummary?.trim() ? { expandedSummary: opts.expandedSummary.trim() } : {}),
    ...(opts.expandedTakeaways?.length ? { expandedTakeaways: opts.expandedTakeaways } : {}),
  };
}

async function writeObservations(
  provider: OipLocalMemoryProvider,
  opts: {
    title: string;
    filename: string;
    contentHash: string;
    learnedAt: string;
    metadata: AudioNoteMetadata;
    transcript: string;
    artifactId: string;
    episodeId: string;
  },
): Promise<number> {
  let count = 0;
  const base = {
    schemaType: SCHEMA_ORG.CreativeWork,
    alfred: { visibility: "private" as const, confidence: 1, assertionType: "explicit" as const },
    learnedAt: opts.learnedAt,
    observedAt: opts.learnedAt,
    drefs: {
      isPartOf: opts.episodeId,
      sourceArtifact: opts.artifactId,
    },
  };

  const queued: Array<{
    name: string;
    text: string;
    extractionMethod: string;
    extra: Record<string, unknown>;
  }> = [];
  const add = async (
    name: string,
    text: string,
    extractionMethod: string,
    extra: Record<string, unknown> = {},
  ) => {
    const cleaned = text.trim();
    if (!cleaned) return;
    queued.push({ name, text: cleaned, extractionMethod, extra });
  };

  if (opts.metadata.location) {
    await add(`${opts.title} · location`, opts.metadata.location, "audio_note_location");
  }
  await add(`${opts.title} · summary`, opts.metadata.summary, "audio_note_summary");
  for (const [i, takeaway] of opts.metadata.takeaways.entries()) {
    await add(`${opts.title} · takeaway ${i + 1}`, takeaway, "audio_note_takeaway");
  }
  for (const [i, step] of opts.metadata.nextSteps.entries()) {
    const bits = [step.text.trim()];
    if (step.assignee) bits.push(`assignee=${step.assignee}`);
    if (step.dueDate) bits.push(`due=${step.dueDate}`);
    const due = parseNoteDueDate(step.dueDate);
    await add(`${opts.title} · action ${i + 1}`, `Action: ${bits.join(" · ")}`, "audio_note_action", {
      ...(due
        ? {
            remindAt: due,
            reminderStatus: "pending",
            reminderReason: "audio_note_action",
          }
        : {}),
    });
  }
  for (const [i, question] of opts.metadata.openQuestions.entries()) {
    await add(`${opts.title} · question ${i + 1}`, question, "audio_note_question");
  }
  for (const chunk of chunkTranscript(opts.transcript)) {
    await add(`${opts.title} · ${chunk.title}`, chunk.text, "audio_note_transcript");
  }
  const embedded = await mapPool(queued, CHUNK_ANALYSIS_CONCURRENCY, (job) =>
    embedPassage(provider.path, job.text),
  );
  for (let i = 0; i < queued.length; i++) {
    const job = queued[i]!;
    const rec = await provider.createRecord(
      "Observation",
      {
        ...base,
        name: job.name,
        text: job.text,
        schema: { "@type": "CreativeWork", name: job.name, text: job.text },
        provenance: audioNoteProvenance({
          filename: opts.filename,
          contentHash: opts.contentHash,
          learnedAt: opts.learnedAt,
          noteName: opts.title,
          extractionMethod: job.extractionMethod,
        }),
        ...job.extra,
      },
    );
    count += 1;
    const vector = embedded[i];
    if (!vector) continue;
    await provider.fileVectors.upsertScoped({
      recordId: rec.id,
      revision: rec.revision,
      text: job.text,
      embedding: vector.embedding,
      personal: false,
      embeddingProvider: vector.provider,
    });
  }
  const stored = embedded.find((item) => item);
  if (stored) {
    await provider.fileVectors.writeStore({ provider: stored.provider, model: stored.model });
  }
  return count;
}

/**
 * Persist the original recording as an Artifact + AudioObject file entity.
 * Used for both the sync ingest path and the async job stub.
 */
export async function storeAudioNoteFile(opts: {
  filename: string;
  bytes: Buffer;
  mimeType?: string;
  profileId?: string;
  providerId?: string;
  provider?: OipLocalMemoryProvider;
  noteName?: string;
}): Promise<{
  artifactId: string;
  fileEntityId: string;
  contentHash: string;
  mimeType: string;
  root: string;
  provider: OipLocalMemoryProvider;
}> {
  const { provider, root } = providerFor(opts);
  const mimeType = audioMimeFromFilename(opts.filename, opts.mimeType);
  const learnedAt = new Date().toISOString();
  const contentHash = hashBytes(opts.bytes);
  const noteName = opts.noteName?.trim() || opts.filename;

  const artifact = await provider.putArtifactBytes(opts.bytes, {
    mimeType,
    originalFilename: opts.filename,
    name: opts.filename,
  });

  const file = await provider.createRecord("Entity", {
    name: opts.filename,
    text: noteName,
    schemaType: SCHEMA_ORG.AudioObject,
    schema: {
      "@type": "AudioObject",
      name: opts.filename,
      encodingFormat: mimeType,
      description: noteName,
    },
    alfred: { entityClass: "audio_note_file", visibility: "private" as const, confidence: 1 },
    learnedAt,
    contentHash,
    originalFilename: opts.filename,
    mimeType,
    provenance: audioNoteProvenance({
      filename: opts.filename,
      contentHash,
      learnedAt,
      noteName,
      extractionMethod: "audio_note_file",
    }),
    drefs: { sourceArtifact: artifact.id },
  });

  return {
    artifactId: artifact.id,
    fileEntityId: file.id,
    contentHash,
    mimeType,
    root,
    provider,
  };
}

export async function beginAudioNote(opts: {
  filename: string;
  bytes: Buffer;
  mimeType?: string;
  title?: string;
  template?: AudioNoteTemplate;
  attendees?: string[];
  location?: string;
  folderDid?: string;
  recordedAt?: string;
  durationSeconds?: number;
  expectedVideos?: number;
  expectedAsides?: number;
  profileId?: string;
  providerId?: string;
  provider?: OipLocalMemoryProvider;
  projectIds?: string[];
}): Promise<AudioNoteIngestResult> {
  if (opts.projectIds?.length && !ambientProjectMembership()) {
    const { projectIds, ...rest } = opts;
    return runWithProjectIds(projectIds, () => beginAudioNote(rest));
  }
  const stored = await storeAudioNoteFile(opts);
  const learnedAt = opts.recordedAt ?? new Date().toISOString();
  const title = opts.title?.trim() || opts.filename.replace(/\.[^.]+$/, "") || "Audio note";
  const metadata = emptyAudioNoteMetadata(opts.template ?? "freeform");
  metadata.attendees = (opts.attendees ?? []).map((a) => a.trim()).filter(Boolean);
  if (opts.location?.trim()) metadata.location = opts.location.trim();

  const episode = await stored.provider.createRecord(
    "Episode",
    {
      name: title,
      text: "",
      schemaType: SCHEMA_ORG.Event,
      schema: episodeSchema({
        title,
        metadata,
        transcript: "",
        processingStatus: "processing",
        filename: opts.filename,
        mimeType: stored.mimeType,
        durationSeconds: opts.durationSeconds,
        expectedVideos: opts.expectedVideos,
        expectedAsides: opts.expectedAsides,
      }),
      alfred: {
        entityClass: metadata.template,
        visibility: "private" as const,
        confidence: 1,
        assertionType: "explicit" as const,
      },
      learnedAt,
      validTimeStart: learnedAt,
      provenance: audioNoteProvenance({
        filename: opts.filename,
        contentHash: stored.contentHash,
        learnedAt,
        noteName: title,
        extractionMethod: "audio_note_episode",
      }),
      drefs: {
        sourceArtifact: stored.artifactId,
        recording: stored.fileEntityId,
        ...(opts.folderDid ? { isPartOf: opts.folderDid } : {}),
      },
    },
  );

  return {
    mode: "audio_note",
    providerId: OIP_LOCAL_MEMORY_PROVIDER_ID,
    filename: opts.filename,
    artifactId: stored.artifactId,
    fileEntityId: stored.fileEntityId,
    episodeId: episode.id,
    created: { entities: 1, episodes: 1, assertions: 0, observations: 0, notes: 1 },
    root: stored.root,
    errors: [],
  };
}

/** Patch note fields without rewriting transcript, photos, or learned-at. */
export async function patchAudioNoteDetails(opts: {
  episodeId: string;
  title?: string;
  metadata: AudioNoteMetadata;
  expandedSummary?: string | null;
  expandedTakeaways?: string[];
  profileId?: string;
  providerId?: string;
  provider?: OipLocalMemoryProvider;
}): Promise<void> {
  const { provider } = providerFor(opts);
  const current = await provider.resolveRef(opts.episodeId);
  if (!current || current.type !== "Episode") {
    throw new Error(`Audio note episode not found: ${opts.episodeId}`);
  }
  const schema = { ...(current.schema ?? {}) } as Record<string, unknown>;
  const title = opts.title?.trim() || current.name || "Audio note";
  schema.name = title;
  schema.description = opts.metadata.summary;
  schema.takeaways = opts.metadata.takeaways;
  schema.nextSteps = opts.metadata.nextSteps;
  schema.openQuestions = opts.metadata.openQuestions;
  schema.attendees = opts.metadata.attendees;
  schema.template = opts.metadata.template;
  if (opts.metadata.location?.trim()) schema.location = opts.metadata.location.trim();
  else delete schema.location;
  if (opts.expandedSummary !== undefined) {
    const expanded = (opts.expandedSummary ?? "").trim();
    if (expanded) schema.expandedSummary = expanded;
    else delete schema.expandedSummary;
  }
  if (opts.expandedTakeaways !== undefined) {
    schema.expandedTakeaways = opts.expandedTakeaways.map((item) => item.trim()).filter(Boolean);
  }
  await provider.updateRecord(opts.episodeId, {
    name: title,
    text: opts.metadata.summary || current.text,
    schema,
    alfred: {
      ...(current.alfred ?? {}),
      entityClass: opts.metadata.template,
      visibility: "private",
      confidence: 1,
    },
  });
}

/** Write the expanded companion summary without touching the brief summary or takeaways. */
export async function updateAudioNoteExpanded(opts: {
  episodeId: string;
  summary: string;
  takeaways: string[];
  profileId?: string;
  providerId?: string;
  provider?: OipLocalMemoryProvider;
}): Promise<void> {
  const { provider } = providerFor(opts);
  const current = await provider.resolveRef(opts.episodeId);
  if (!current || current.type !== "Episode") {
    throw new Error(`Audio note episode not found: ${opts.episodeId}`);
  }
  const schema = { ...(current.schema ?? {}) } as Record<string, unknown>;
  schema.expandedSummary = opts.summary.trim();
  schema.expandedTakeaways = opts.takeaways.map((item) => item.trim()).filter(Boolean);
  await provider.updateRecord(opts.episodeId, { schema });
}

export async function updateAudioNoteProgress(opts: {
  episodeId: string;
  transcript: string;
  processingStatus?: AudioNoteProcessingStatus;
  durationSeconds?: number;
  profileId?: string;
  providerId?: string;
  provider?: OipLocalMemoryProvider;
}): Promise<void> {
  const { provider } = providerFor(opts);
  const current = await provider.resolveRef(opts.episodeId);
  if (!current || current.type !== "Episode") return;
  const schema = { ...(current.schema ?? {}) } as Record<string, unknown>;
  schema.transcript = opts.transcript;
  if (opts.processingStatus) schema.processingStatus = opts.processingStatus;
  if (opts.durationSeconds != null) schema.durationSeconds = opts.durationSeconds;
  await provider.updateRecord(opts.episodeId, { schema });
}

export async function completeAudioNote(opts: {
  episodeId: string;
  transcript: string;
  metadata: AudioNoteMetadata;
  title?: string;
  processingStatus?: AudioNoteProcessingStatus;
  profileId?: string;
  providerId?: string;
  provider?: OipLocalMemoryProvider;
  writeObservations?: boolean;
  projectIds?: string[];
}): Promise<AudioNoteIngestResult> {
  if (opts.projectIds?.length && !ambientProjectMembership()) {
    const { projectIds, ...rest } = opts;
    return runWithProjectIds(projectIds, () => completeAudioNote(rest));
  }
  const { provider, providerId, root } = providerFor(opts);
  const current = await provider.resolveRef(opts.episodeId);
  if (!current || current.type !== "Episode") {
    throw new Error(`Audio note episode not found: ${opts.episodeId}`);
  }

  const schema = (current.schema ?? {}) as Record<string, unknown>;
  const filename =
    (typeof schema.originalFilename === "string" && schema.originalFilename) ||
    (typeof current.originalFilename === "string" && current.originalFilename) ||
    current.name ||
    "recording.m4a";
  const mimeType =
    (typeof schema.encodingFormat === "string" && schema.encodingFormat) ||
    current.mimeType ||
    audioMimeFromFilename(filename);
  const artifactId = String(current.drefs?.sourceArtifact ?? current.sourceArtifact ?? "");
  const fileEntityId = String(current.drefs?.recording ?? "");
  const contentHash =
    (typeof current.provenance?.contentHash === "string" && current.provenance.contentHash) ||
    current.contentHash ||
    "";
  const title = opts.title?.trim() || current.name || filename.replace(/\.[^.]+$/, "");
  const learnedAt =
    (typeof current.provenance?.learnedAt === "string" && current.provenance.learnedAt) ||
    current.learnedAt ||
    current.createdAt ||
    new Date().toISOString();
  const processingStatus = opts.processingStatus ?? "completed";
  const durationSeconds =
    typeof schema.durationSeconds === "number" ? schema.durationSeconds : undefined;
  const latest = await provider.resolveRef(opts.episodeId);
  const latestSchema = (latest?.schema ?? schema) as Record<string, unknown>;
  const photos = photosFromSchema(latestSchema);
  const videos = videosFromSchema(latestSchema);
  const expectedVideos =
    typeof latestSchema.expectedVideos === "number" ? latestSchema.expectedVideos : undefined;
  const expectedAsides =
    typeof latestSchema.expectedAsides === "number" ? latestSchema.expectedAsides : undefined;
  const asides = asidesFromSchema(latestSchema);
  const videoAudioStitched = latestSchema.videoAudioStitched === true;
  const expandedSummary =
    typeof latestSchema.expandedSummary === "string" ? latestSchema.expandedSummary : undefined;
  const expandedTakeaways = Array.isArray(latestSchema.expandedTakeaways)
    ? latestSchema.expandedTakeaways.map((item) => String(item)).filter((item) => item.trim())
    : undefined;

  const updated = await provider.updateRecord(
    opts.episodeId,
    {
      name: title,
      text: opts.metadata.summary || current.text,
      schema: episodeSchema({
        title,
        metadata: opts.metadata,
        transcript: opts.transcript,
        processingStatus,
        filename,
        mimeType,
        durationSeconds,
        photos,
        videos,
        expectedVideos,
        expectedAsides,
        asides,
        videoAudioStitched,
        expandedSummary,
        expandedTakeaways,
      }),
      alfred: {
        ...(current.alfred ?? {}),
        entityClass: opts.metadata.template,
        visibility: "private",
        confidence: 1,
      },
      provenance: {
        ...(current.provenance ?? {}),
        sourceType: "audio_note",
        noteName: title,
        learnedAt,
        extractionMethod: "audio_note_episode",
      },
    },
  );

  let observations = 0;
  if (opts.writeObservations !== false && processingStatus === "completed" && artifactId) {
    observations = await writeObservations(provider, {
      title,
      filename,
      contentHash,
      learnedAt,
      metadata: opts.metadata,
      transcript: opts.transcript,
      artifactId,
      episodeId: updated.id,
    });
  }

  return {
    mode: "audio_note",
    providerId,
    filename,
    artifactId,
    fileEntityId,
    episodeId: updated.id,
    created: { entities: 0, episodes: 0, assertions: 0, observations, notes: 1 },
    root,
    errors: [],
  };
}

/**
 * Full sync ingest: store the recording, create the Episode, and write
 * summary / takeaway / action / transcript Observations.
 */
export async function ingestAudioNote(opts: {
  filename: string;
  bytes: Buffer;
  mimeType?: string;
  title?: string;
  transcript: string;
  metadata: AudioNoteMetadata;
  recordedAt?: string;
  endedAt?: string;
  durationSeconds?: number;
  profileId?: string;
  providerId?: string;
  provider?: OipLocalMemoryProvider;
  projectIds?: string[];
}): Promise<AudioNoteIngestResult> {
  if (opts.projectIds?.length && !ambientProjectMembership()) {
    const { projectIds, ...rest } = opts;
    return runWithProjectIds(projectIds, () => ingestAudioNote(rest));
  }
  const { provider } = providerFor(opts);
  const started = await beginAudioNote({
    filename: opts.filename,
    bytes: opts.bytes,
    mimeType: opts.mimeType,
    title: opts.title?.trim() || opts.metadata.summary.slice(0, 80) || undefined,
    template: opts.metadata.template,
    attendees: opts.metadata.attendees,
    recordedAt: opts.recordedAt,
    durationSeconds: opts.durationSeconds,
    profileId: opts.profileId,
    providerId: opts.providerId,
    provider,
  });

  return completeAudioNote({
    episodeId: started.episodeId,
    transcript: opts.transcript,
    metadata: opts.metadata,
    title: opts.title?.trim() || started.filename.replace(/\.[^.]+$/, ""),
    profileId: opts.profileId,
    providerId: opts.providerId,
    provider,
  }).then((done) => ({
    ...done,
    artifactId: started.artifactId,
    fileEntityId: started.fileEntityId,
    created: {
      entities: started.created.entities,
      episodes: started.created.episodes,
      assertions: 0,
      observations: done.created.observations,
      notes: 1,
    },
  }));
}

export function isAudioNoteEpisode(rev: MemoryRevision | null | undefined): rev is MemoryRevision {
  if (!rev || rev.type !== "Episode") return false;
  if (rev.provenance?.sourceType === "audio_note") return true;
  const schema = rev.schema ?? {};
  return schema["@type"] === "Event" && typeof schema.transcript === "string" && schema.processingStatus != null;
}

export function audioNoteFromEpisode(rev: MemoryRevision): {
  id: string;
  title: string;
  template: AudioNoteTemplate;
  processingStatus: AudioNoteProcessingStatus;
  summary: string;
  takeaways: string[];
  nextSteps: AudioNoteActionItem[];
  openQuestions: string[];
  attendees: string[];
  location: string | null;
  transcript: string;
  artifactId: string | null;
  fileEntityId: string | null;
  durationSeconds: number | null;
  createdAt: string;
  updatedAt: string;
  filename: string | null;
  photos: AudioNotePhoto[];
  videos: AudioNoteVideo[];
  expectedVideos: number;
  videoAudioStitched: boolean;
  expandedSummary: string | null;
  expandedTakeaways: string[];
} {
  const schema = (rev.schema ?? {}) as Record<string, unknown>;
  const templateRaw = typeof schema.template === "string" ? schema.template : "freeform";
  const template = (AUDIO_NOTE_TEMPLATES as readonly string[]).includes(templateRaw)
    ? (templateRaw as AudioNoteTemplate)
    : "freeform";
  const statusRaw = typeof schema.processingStatus === "string" ? schema.processingStatus : "completed";
  const processingStatus: AudioNoteProcessingStatus =
    statusRaw === "processing" || statusRaw === "failed" ? statusRaw : "completed";

  const nextSteps = Array.isArray(schema.nextSteps)
    ? schema.nextSteps
        .map((step) => {
          if (typeof step === "string") return { text: step };
          if (step && typeof step === "object") {
            const s = step as Record<string, unknown>;
            return {
              text: String(s.text || s.task || s.action || ""),
              assignee: s.assignee ? String(s.assignee) : undefined,
              dueDate: s.dueDate ? String(s.dueDate) : undefined,
            };
          }
          return { text: "" };
        })
        .filter((s) => s.text.trim())
    : [];

  return {
    id: rev.id,
    title: rev.name || (typeof schema.name === "string" ? schema.name : "Audio note"),
    template,
    processingStatus,
    summary: (typeof schema.description === "string" && schema.description) || rev.text || "",
    takeaways: Array.isArray(schema.takeaways) ? schema.takeaways.map((t) => String(t)) : [],
    nextSteps,
    openQuestions: Array.isArray(schema.openQuestions)
      ? schema.openQuestions.map((q) => String(q))
      : [],
    attendees: Array.isArray(schema.attendees) ? schema.attendees.map((a) => String(a)) : [],
    location: typeof schema.location === "string" && schema.location.trim() ? schema.location.trim() : null,
    transcript: typeof schema.transcript === "string" ? schema.transcript : "",
    artifactId: firstRef(rev.drefs?.sourceArtifact) ?? firstRef(rev.sourceArtifact),
    fileEntityId: firstRef(rev.drefs?.recording),
    durationSeconds: typeof schema.durationSeconds === "number" ? schema.durationSeconds : null,
    createdAt: rev.createdAt,
    updatedAt: rev.updatedAt,
    filename:
      (typeof schema.originalFilename === "string" && schema.originalFilename) ||
      rev.originalFilename ||
      null,
    photos: photosFromSchema(schema),
    videos: videosFromSchema(schema),
    expectedVideos: typeof schema.expectedVideos === "number" && schema.expectedVideos > 0
      ? Math.round(schema.expectedVideos)
      : 0,
    videoAudioStitched: schema.videoAudioStitched === true,
    expandedSummary:
      typeof schema.expandedSummary === "string" && schema.expandedSummary.trim()
        ? schema.expandedSummary.trim()
        : null,
    expandedTakeaways: Array.isArray(schema.expandedTakeaways)
      ? schema.expandedTakeaways.map((item) => String(item)).filter((item) => item.trim())
      : [],
  };
}

export function formatAudioNoteOffset(seconds: number): string {
  const total = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  }
  return `${minutes}:${secs.toString().padStart(2, "0")}`;
}

export function photosFromSchema(schema: Record<string, unknown> | null | undefined): AudioNotePhoto[] {
  if (!schema || !Array.isArray(schema.photos)) return [];
  return schema.photos.map(normalizeAudioNotePhoto).filter((photo): photo is AudioNotePhoto => Boolean(photo));
}

export function asidesFromSchema(schema: Record<string, unknown> | null | undefined): AudioNoteAside[] {
  if (!schema || !Array.isArray(schema.asides)) return [];
  const asides: AudioNoteAside[] = [];
  for (const raw of schema.asides) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    const transcript = typeof row.transcript === "string" ? row.transcript.trim() : "";
    if (!transcript) continue;
    const offsetSeconds = typeof row.offsetSeconds === "number" && Number.isFinite(row.offsetSeconds)
      ? Math.max(0, Math.round(row.offsetSeconds))
      : 0;
    const audioFileOffsetSeconds =
      typeof row.audioFileOffsetSeconds === "number" && Number.isFinite(row.audioFileOffsetSeconds)
        ? Math.max(0, row.audioFileOffsetSeconds)
        : offsetSeconds;
    const durationSeconds = typeof row.durationSeconds === "number" && Number.isFinite(row.durationSeconds)
      ? Math.max(0, Math.round(row.durationSeconds))
      : 0;
    const id = typeof row.id === "string" && row.id.trim() ? row.id.trim() : `aside-${asides.length + 1}`;
    asides.push({ id, offsetSeconds, audioFileOffsetSeconds, durationSeconds, transcript });
  }
  return asides;
}

export async function saveAudioNoteAsides(opts: {
  episodeId: string;
  asides: AudioNoteAside[];
  profileId?: string;
  providerId?: string;
  provider?: OipLocalMemoryProvider;
}): Promise<AudioNoteAside[]> {
  const { provider } = providerFor(opts);
  const current = await provider.resolveRef(opts.episodeId);
  if (!current || current.type !== "Episode") throw new Error("Note not found");
  const schema = { ...(current.schema ?? {}) } as Record<string, unknown>;
  const asides = asidesFromSchema({ asides: opts.asides });
  schema.asides = asides;
  await provider.updateRecord(opts.episodeId, { schema });
  return asides;
}

export async function loadAudioNoteAsides(opts: {
  episodeId: string;
  profileId?: string;
  providerId?: string;
  provider?: OipLocalMemoryProvider;
}): Promise<AudioNoteAside[]> {
  const { provider } = providerFor(opts);
  const current = await provider.resolveRef(opts.episodeId);
  return asidesFromSchema((current?.schema ?? null) as Record<string, unknown> | null);
}

export function videosFromSchema(schema: Record<string, unknown> | null | undefined): AudioNoteVideo[] {
  if (!schema || !Array.isArray(schema.videos)) return [];
  return schema.videos.map(normalizeAudioNoteVideo).filter((video): video is AudioNoteVideo => Boolean(video));
}

export async function attachAudioNotePhoto(opts: {
  episodeId: string;
  filename: string;
  bytes: Buffer;
  mimeType?: string;
  offsetSeconds: number;
  capturedAt?: string;
  analysis?: AudioNotePhotoAnalysis;
  analysisStatus?: AudioNotePhotoAnalysisStatus;
  analysisError?: string;
  sourceVideoId?: string;
  profileId?: string;
  providerId?: string;
  provider?: OipLocalMemoryProvider;
}): Promise<AudioNotePhoto> {
  const { provider } = providerFor(opts);
  const current = await provider.resolveRef(opts.episodeId);
  if (!current || current.type !== "Episode") {
    throw new Error(`Audio note episode not found: ${opts.episodeId}`);
  }

  const filename = opts.filename.trim() || `note-still-${Date.now()}.jpg`;
  const mimeType = opts.mimeType?.startsWith("image/")
    ? opts.mimeType
    : photoMimeFromFilename(filename);
  const learnedAt = opts.capturedAt?.trim() || new Date().toISOString();
  const contentHash = hashBytes(opts.bytes);
  const schema = { ...(current.schema ?? {}) } as Record<string, unknown>;
  const title = current.name || "Audio note";
  const offsetLabel = formatAudioNoteOffset(opts.offsetSeconds);
  const displayName = `${title} · still at ${offsetLabel}`;
  const description = opts.analysis?.summary || `${title} still captured at ${offsetLabel} in the recording.`;

  const artifact = await provider.putArtifactBytes(opts.bytes, {
    mimeType,
    originalFilename: filename,
    name: displayName,
  });
  await provider.updateRecord(artifact.id, {
    name: displayName,
    text: description,
    originalFilename: filename,
    mimeType,
    drefs: { isPartOf: current.id },
    provenance: audioNoteProvenance({
      filename,
      contentHash,
      learnedAt,
      noteName: title,
      extractionMethod: "audio_note_photo",
    }),
  });

  const file = await provider.createRecord("Entity", {
    name: displayName,
    text: description,
    schemaType: SCHEMA_ORG.ImageObject,
    schema: {
      "@type": "ImageObject",
      name: displayName,
      encodingFormat: mimeType,
      description,
      originalFilename: filename,
    },
    alfred: { entityClass: "audio_note_photo", visibility: "private" as const, confidence: 1 },
    learnedAt,
    contentHash,
    originalFilename: filename,
    mimeType,
    provenance: audioNoteProvenance({
      filename,
      contentHash,
      learnedAt,
      noteName: title,
      extractionMethod: "audio_note_photo",
    }),
    drefs: {
      sourceArtifact: artifact.id,
      isPartOf: current.id,
    },
  });

  const photo: AudioNotePhoto = {
    id: artifact.id,
    artifactId: artifact.id,
    fileEntityId: file.id,
    filename,
    mimeType,
    offsetSeconds: Math.max(0, Math.round(opts.offsetSeconds || 0)),
    capturedAt: learnedAt,
    analysisStatus: opts.analysisStatus ?? (opts.analysis ? "completed" : "pending"),
    ...(opts.analysis ? { analysis: opts.analysis } : {}),
    ...(opts.analysisError ? { analysisError: opts.analysisError } : {}),
    ...(opts.sourceVideoId?.trim() ? { sourceVideoId: opts.sourceVideoId.trim() } : {}),
  };
  const latest = await provider.resolveRef(opts.episodeId);
  const latestSchema = { ...(latest?.schema ?? schema) } as Record<string, unknown>;
  const latestPhotos = photosFromSchema(latestSchema);
  latestPhotos.push(photo);
  latestSchema.photos = latestPhotos;

  await provider.updateRecord(opts.episodeId, {
    schema: latestSchema,
    drefs: {
      ...(latest?.drefs ?? current.drefs ?? {}),
      hasPart: appendDref(latest?.drefs?.hasPart ?? current.drefs?.hasPart, file.id),
    },
  });
  if (photo.analysisStatus === "completed" && photo.analysis) {
    await writePhotoObservation(provider, {
      title,
      filename,
      contentHash,
      learnedAt,
      artifactId: artifact.id,
      episodeId: current.id,
      photo,
    });
  }
  return photo;
}

export async function updateAudioNotePhoto(opts: {
  episodeId: string;
  photoId: string;
  analysis?: AudioNotePhotoAnalysis;
  analysisStatus?: AudioNotePhotoAnalysisStatus;
  analysisError?: string;
  profileId?: string;
  providerId?: string;
  provider?: OipLocalMemoryProvider;
}): Promise<AudioNotePhoto | null> {
  const { provider } = providerFor(opts);
  const current = await provider.resolveRef(opts.episodeId);
  if (!current || current.type !== "Episode") {
    throw new Error(`Audio note episode not found: ${opts.episodeId}`);
  }
  const schema = { ...(current.schema ?? {}) } as Record<string, unknown>;
  const photos = photosFromSchema(schema);
  const index = photos.findIndex((photo) => photo.id === opts.photoId || photo.artifactId === opts.photoId);
  if (index < 0) return null;

  const previous = photos[index]!;
  const next: AudioNotePhoto = {
    ...previous,
    ...(opts.analysis ? { analysis: opts.analysis } : {}),
    ...(opts.analysisStatus ? { analysisStatus: opts.analysisStatus } : {}),
    analysisError: opts.analysisError,
  };
  photos[index] = next;
  schema.photos = photos;
  await provider.updateRecord(opts.episodeId, { schema });

  const shouldWrite =
    next.analysisStatus === "completed" &&
    next.analysis &&
    previous.analysisStatus !== "completed";
  if (shouldWrite) {
    const artifactId = String(current.drefs?.sourceArtifact ?? current.sourceArtifact ?? next.artifactId);
    const contentHash =
      (typeof current.provenance?.contentHash === "string" && current.provenance.contentHash) ||
      current.contentHash ||
      "";
    await writePhotoObservation(provider, {
      title: current.name || "Audio note",
      filename: next.filename,
      contentHash,
      learnedAt: next.capturedAt,
      artifactId,
      episodeId: current.id,
      photo: next,
    });
  }
  return next;
}

export async function attachAudioNoteVideo(opts: {
  episodeId: string;
  filename: string;
  bytes: Buffer;
  mimeType?: string;
  offsetSeconds: number;
  durationSeconds: number;
  audioFileOffsetSeconds?: number;
  capturedAt?: string;
  posterPhotoId?: string;
  profileId?: string;
  providerId?: string;
  provider?: OipLocalMemoryProvider;
}): Promise<AudioNoteVideo> {
  const { provider } = providerFor(opts);
  const current = await provider.resolveRef(opts.episodeId);
  if (!current || current.type !== "Episode") {
    throw new Error(`Audio note episode not found: ${opts.episodeId}`);
  }

  const filename = opts.filename.trim() || `note-video-${Date.now()}.mp4`;
  const mimeType = opts.mimeType?.startsWith("video/")
    ? opts.mimeType
    : videoMimeFromFilename(filename);
  const learnedAt = opts.capturedAt?.trim() || new Date().toISOString();
  const contentHash = hashBytes(opts.bytes);
  const title = current.name || "Audio note";
  const offsetLabel = formatAudioNoteOffset(opts.offsetSeconds);
  const displayName = `${title} · video at ${offsetLabel}`;

  const artifact = await provider.putArtifactBytes(opts.bytes, {
    mimeType,
    originalFilename: filename,
    name: displayName,
  });
  await provider.updateRecord(artifact.id, {
    name: displayName,
    text: displayName,
    originalFilename: filename,
    mimeType,
    drefs: { isPartOf: current.id },
    provenance: audioNoteProvenance({
      filename,
      contentHash,
      learnedAt,
      noteName: title,
      extractionMethod: "audio_note_video",
    }),
  });

  const file = await provider.createRecord("Entity", {
    name: displayName,
    text: displayName,
    schemaType: SCHEMA_ORG.VideoObject,
    schema: {
      "@type": "VideoObject",
      name: displayName,
      encodingFormat: mimeType,
      description: `${title} video captured at ${offsetLabel} in the recording.`,
      originalFilename: filename,
    },
    alfred: { entityClass: "audio_note_video", visibility: "private" as const, confidence: 1 },
    learnedAt,
    contentHash,
    originalFilename: filename,
    mimeType,
    provenance: audioNoteProvenance({
      filename,
      contentHash,
      learnedAt,
      noteName: title,
      extractionMethod: "audio_note_video",
    }),
    drefs: {
      sourceArtifact: artifact.id,
      isPartOf: current.id,
    },
  });

  const video: AudioNoteVideo = {
    id: artifact.id,
    artifactId: artifact.id,
    fileEntityId: file.id,
    filename,
    mimeType,
    offsetSeconds: Math.max(0, Math.round(opts.offsetSeconds || 0)),
    durationSeconds: Math.max(0, Math.round(opts.durationSeconds || 0)),
    audioFileOffsetSeconds: Math.max(
      0,
      typeof opts.audioFileOffsetSeconds === "number" && Number.isFinite(opts.audioFileOffsetSeconds)
        ? opts.audioFileOffsetSeconds
        : opts.offsetSeconds || 0,
    ),
    capturedAt: learnedAt,
    ...(opts.posterPhotoId?.trim() ? { posterPhotoId: opts.posterPhotoId.trim() } : {}),
  };
  const latest = await provider.resolveRef(opts.episodeId);
  const latestSchema = { ...(latest?.schema ?? current.schema ?? {}) } as Record<string, unknown>;
  const latestVideos = videosFromSchema(latestSchema);
  latestVideos.push(video);
  latestSchema.videos = latestVideos;

  await provider.updateRecord(
    opts.episodeId,
    {
      schema: latestSchema,
      drefs: {
        ...(latest?.drefs ?? current.drefs ?? {}),
        hasPart: appendDref(latest?.drefs?.hasPart ?? current.drefs?.hasPart, file.id),
      },
    },
  );
  return video;
}

export async function replaceAudioNoteFile(opts: {
  episodeId: string;
  bytes: Buffer;
  filename: string;
  mimeType?: string;
  durationSeconds?: number;
  videoAudioStitched?: boolean;
  profileId?: string;
  providerId?: string;
  provider?: OipLocalMemoryProvider;
}): Promise<void> {
  const { provider } = providerFor(opts);
  const current = await provider.resolveRef(opts.episodeId);
  if (!current || current.type !== "Episode") {
    throw new Error(`Audio note episode not found: ${opts.episodeId}`);
  }
  const filename = opts.filename.trim() || "recording-stitched.wav";
  const mimeType = audioMimeFromFilename(filename, opts.mimeType);
  const contentHash = hashBytes(opts.bytes);
  const artifact = await provider.putArtifactBytes(opts.bytes, {
    mimeType,
    originalFilename: filename,
    name: filename,
  });
  const schema = { ...(current.schema ?? {}) } as Record<string, unknown>;
  schema.encodingFormat = mimeType;
  schema.originalFilename = filename;
  if (opts.durationSeconds != null) schema.durationSeconds = opts.durationSeconds;
  if (opts.videoAudioStitched) schema.videoAudioStitched = true;

  const fileEntityId = firstRef(current.drefs?.recording);
  if (fileEntityId) {
    await provider.updateRecord(fileEntityId, {
      name: filename,
      contentHash,
      originalFilename: filename,
      mimeType,
      drefs: {
        ...((await provider.resolveRef(fileEntityId))?.drefs ?? {}),
        sourceArtifact: artifact.id,
      },
    });
  }

  await provider.updateRecord(opts.episodeId, {
    schema,
    drefs: {
      ...(current.drefs ?? {}),
      sourceArtifact: artifact.id,
      ...(fileEntityId ? { recording: fileEntityId } : {}),
    },
  });
}

function normalizeAudioNotePhoto(raw: unknown): AudioNotePhoto | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === "string" && rec.id.trim()
    ? rec.id.trim()
    : typeof rec.artifactId === "string" && rec.artifactId.trim()
      ? rec.artifactId.trim()
      : "";
  if (!id) return null;
  const statusRaw = typeof rec.analysisStatus === "string" ? rec.analysisStatus : "pending";
  const analysisStatus: AudioNotePhotoAnalysisStatus =
    statusRaw === "completed" || statusRaw === "failed" ? statusRaw : "pending";
  const analysis = rec.analysis && typeof rec.analysis === "object"
    ? normalizeStoredPhotoAnalysis(rec.analysis as Record<string, unknown>)
    : undefined;
  return {
    id,
    artifactId: typeof rec.artifactId === "string" && rec.artifactId.trim() ? rec.artifactId.trim() : id,
    fileEntityId: typeof rec.fileEntityId === "string" && rec.fileEntityId.trim() ? rec.fileEntityId.trim() : null,
    filename: typeof rec.filename === "string" && rec.filename.trim() ? rec.filename.trim() : "note-still.jpg",
    mimeType: typeof rec.mimeType === "string" && rec.mimeType.trim() ? rec.mimeType.trim() : "image/jpeg",
    offsetSeconds: typeof rec.offsetSeconds === "number" && Number.isFinite(rec.offsetSeconds)
      ? Math.max(0, Math.round(rec.offsetSeconds))
      : 0,
    capturedAt: typeof rec.capturedAt === "string" && rec.capturedAt.trim()
      ? rec.capturedAt
      : new Date().toISOString(),
    analysisStatus,
    ...(analysis ? { analysis } : {}),
    ...(typeof rec.analysisError === "string" && rec.analysisError.trim()
      ? { analysisError: rec.analysisError }
      : {}),
    ...(typeof rec.sourceVideoId === "string" && rec.sourceVideoId.trim()
      ? { sourceVideoId: rec.sourceVideoId.trim() }
      : {}),
  };
}

function normalizeAudioNoteVideo(raw: unknown): AudioNoteVideo | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === "string" && rec.id.trim()
    ? rec.id.trim()
    : typeof rec.artifactId === "string" && rec.artifactId.trim()
      ? rec.artifactId.trim()
      : "";
  if (!id) return null;
  return {
    id,
    artifactId: typeof rec.artifactId === "string" && rec.artifactId.trim() ? rec.artifactId.trim() : id,
    fileEntityId: typeof rec.fileEntityId === "string" && rec.fileEntityId.trim() ? rec.fileEntityId.trim() : null,
    filename: typeof rec.filename === "string" && rec.filename.trim() ? rec.filename.trim() : "note-video.mp4",
    mimeType: typeof rec.mimeType === "string" && rec.mimeType.trim() ? rec.mimeType.trim() : "video/mp4",
    offsetSeconds: typeof rec.offsetSeconds === "number" && Number.isFinite(rec.offsetSeconds)
      ? Math.max(0, Math.round(rec.offsetSeconds))
      : 0,
    durationSeconds: typeof rec.durationSeconds === "number" && Number.isFinite(rec.durationSeconds)
      ? Math.max(0, Math.round(rec.durationSeconds))
      : 0,
    audioFileOffsetSeconds: typeof rec.audioFileOffsetSeconds === "number" && Number.isFinite(rec.audioFileOffsetSeconds)
      ? Math.max(0, rec.audioFileOffsetSeconds)
      : typeof rec.offsetSeconds === "number" && Number.isFinite(rec.offsetSeconds)
        ? Math.max(0, rec.offsetSeconds)
        : 0,
    capturedAt: typeof rec.capturedAt === "string" && rec.capturedAt.trim()
      ? rec.capturedAt
      : new Date().toISOString(),
    ...(typeof rec.posterPhotoId === "string" && rec.posterPhotoId.trim()
      ? { posterPhotoId: rec.posterPhotoId.trim() }
      : {}),
  };
}

function normalizeStoredPhotoAnalysis(raw: Record<string, unknown>): AudioNotePhotoAnalysis {
  return {
    summary: typeof raw.summary === "string" ? raw.summary : "",
    fullText: typeof raw.fullText === "string" ? raw.fullText : "",
    handwrittenNotes: Array.isArray(raw.handwrittenNotes) ? raw.handwrittenNotes as AudioNotePhotoAnalysis["handwrittenNotes"] : [],
    names: Array.isArray(raw.names) ? raw.names.map((item) => String(item)) : [],
    dates: Array.isArray(raw.dates) ? raw.dates.map((item) => String(item)) : [],
    places: Array.isArray(raw.places) ? raw.places.map((item) => String(item)) : [],
    objects: Array.isArray(raw.objects) ? raw.objects.map((item) => String(item)) : [],
    ...(typeof raw.documentType === "string" && raw.documentType.trim()
      ? { documentType: raw.documentType.trim() }
      : {}),
    ...(typeof raw.backend === "string" && raw.backend.trim() ? { backend: raw.backend.trim() } : {}),
    ...(typeof raw.model === "string" && raw.model.trim() ? { model: raw.model.trim() } : {}),
  };
}

async function writePhotoObservation(
  provider: OipLocalMemoryProvider,
  opts: {
    title: string;
    filename: string;
    contentHash: string;
    learnedAt: string;
    artifactId: string;
    episodeId: string;
    photo: AudioNotePhoto;
  },
): Promise<void> {
  const analysis = opts.photo.analysis;
  if (!analysis) return;
  const offset = formatAudioNoteOffset(opts.photo.offsetSeconds);
  const parts = [
    `Photo taken at ${offset} in the recording.`,
    analysis.summary.trim(),
    analysis.fullText.trim() ? `Text in image:\n${analysis.fullText.trim()}` : "",
    analysis.names.length ? `Names: ${analysis.names.join(", ")}` : "",
  ].filter(Boolean);
  const text = parts.join("\n\n").trim();
  if (!text) return;
  await provider.createRecord(
    "Observation",
    {
      name: `${opts.title} · photo at ${offset}`,
      text,
      schemaType: SCHEMA_ORG.CreativeWork,
      schema: { "@type": "CreativeWork", name: `${opts.title} · photo at ${offset}`, text },
      alfred: { visibility: "private" as const, confidence: 1, assertionType: "explicit" as const },
      learnedAt: opts.learnedAt,
      observedAt: opts.learnedAt,
      drefs: {
        isPartOf: opts.episodeId,
        sourceArtifact: opts.artifactId,
      },
      provenance: audioNoteProvenance({
        filename: opts.filename,
        contentHash: opts.contentHash,
        learnedAt: opts.learnedAt,
        noteName: opts.title,
        extractionMethod: "audio_note_photo",
      }),
    },
  );
}

function parseNoteDueDate(raw?: string): string | null {
  const value = raw?.trim();
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 10);
}

function appendDref(current: unknown, id: string): string | string[] {
  const list: string[] = [];
  const add = (value: unknown) => {
    if (typeof value === "string" && value.trim() && !list.includes(value.trim())) {
      list.push(value.trim());
    } else if (Array.isArray(value)) {
      value.forEach(add);
    }
  };
  add(current);
  add(id);
  return list.length <= 1 ? (list[0] ?? id) : list;
}

function firstRef(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (Array.isArray(value)) {
    const hit = value.find((item) => typeof item === "string" && item.trim());
    return hit ? String(hit).trim() : null;
  }
  return null;
}

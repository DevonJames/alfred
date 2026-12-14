import { open, readFile, stat } from "node:fs/promises";
import {
  analyzePhoto,
  attachAudioNotePhoto,
  attachAudioNoteVideo,
  audioMimeFromFilename,
  audioNoteFromEpisode,
  beginAudioNote,
  completeAudioNote,
  ingestAudioNote,
  loadAudioNoteAsides,
  saveAudioNoteAsides,
  patchAudioNoteDetails,
  isAudioNoteEpisode,
  replaceAudioNoteFile,
  updateAudioNoteExpanded,
  updateAudioNotePhoto,
  updateAudioNoteProgress,
  type AudioNoteAside,
  type AudioNoteMetadata,
  type AudioNotePhoto,
  type AudioNoteTemplate,
  type AudioNoteVideo,
  type TaggedHash,
} from "@alfred/memory";
import { loadDesktopSettings } from "../desktop-settings.js";
import { activeProfileId, oipForProfile } from "../oip-memory.js";
import {
  extractVideoFirstFrame,
  probeAudioDurationSeconds,
  stitchVideoAudioClips,
} from "./audio-chunks.js";
import { createNoteJob, latestJobForNote, listNoteJobs, updateNoteJob, type NoteJob } from "./jobs.js";
import {
  briefAudioPath,
  getNoteBriefAudioChunk,
  getNoteBriefAudioMeta,
  NOTE_BRIEF_CHUNK_BYTES,
  readNoteBriefAudio,
  speechHash,
  synthesizeNoteBriefMp3,
  writeNoteBriefAudio,
} from "./brief-tts.js";
import { formatNoteReport } from "./report.js";
import { formatNoteForSpeech } from "./speech.js";
import { expandAudioNote, formatPhotoContext, summarizeAudioNote } from "./summarization.js";
import { transcribeAudioNote } from "./stt.js";

export interface NoteAttendee {
  name: string;
}

export interface AudioNoteDto {
  id: string;
  title: string;
  template: AudioNoteTemplate;
  processingStatus: "processing" | "completed" | "failed";
  summary: string;
  takeaways: string[];
  nextSteps: Array<{ text: string; assignee?: string; dueDate?: string }>;
  openQuestions: string[];
  attendees: NoteAttendee[];
  location: string | null;
  transcript: string;
  audioUrl: string;
  artifactId: string | null;
  fileEntityId: string | null;
  episodeId: string;
  durationSeconds: number | null;
  createdAt: string;
  updatedAt: string;
  jobId?: string;
  job?: NoteJob | null;
  photos: AudioNotePhotoDto[];
  videos: AudioNoteVideoDto[];
  expectedVideos: number;
  videoAudioStitched: boolean;
  expandedSummary: string | null;
  expandedTakeaways: string[];
}

export interface AudioNoteVideoDto extends AudioNoteVideo {
  url: string;
}

export interface AudioNotePhotoDto extends AudioNotePhoto {
  url: string;
}

function attendeesFromForm(raw: unknown): string[] {
  if (!raw) return [];
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return attendeesFromForm(parsed);
    } catch {
      return raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  if (Array.isArray(raw)) {
    return raw
      .map((item) => {
        if (typeof item === "string") return item.trim();
        if (item && typeof item === "object" && "name" in item) {
          return String((item as { name: unknown }).name).trim();
        }
        return "";
      })
      .filter(Boolean);
  }
  return [];
}

function templateFromForm(raw: unknown): AudioNoteTemplate {
  const value = String(raw ?? "freeform").toLowerCase();
  if (value === "meeting" || value === "brainstorm" || value === "checkin" || value === "freeform") {
    return value;
  }
  return "freeform";
}

function toListDto(note: AudioNoteDto): AudioNoteDto {
  return {
    ...note,
    transcript:
      note.processingStatus === "processing" && !note.summary.trim()
        ? note.transcript.slice(0, 280)
        : "",
    expandedSummary: null,
    expandedTakeaways: [],
    takeaways: [],
    nextSteps: [],
    openQuestions: [],
    photos: note.photos.map((photo) => ({
      ...photo,
      analysis: undefined,
      analysisError: undefined,
    })),
  };
}

function toDto(
  note: ReturnType<typeof audioNoteFromEpisode>,
  opts?: { jobId?: string; job?: NoteJob | null },
): AudioNoteDto {
  const job = opts?.job ?? latestJobForNote(note.id);
  return {
    id: note.id,
    title: note.title,
    template: note.template,
    processingStatus: note.processingStatus,
    summary: note.summary,
    takeaways: note.takeaways,
    nextSteps: note.nextSteps,
    openQuestions: note.openQuestions,
    attendees: note.attendees.map((name) => ({ name })),
    location: note.location,
    transcript: note.transcript,
    audioUrl: `/api/notes/${encodeURIComponent(note.id)}/audio`,
    artifactId: note.artifactId,
    fileEntityId: note.fileEntityId,
    episodeId: note.id,
    durationSeconds: note.durationSeconds,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    jobId: opts?.jobId ?? job?.id,
    job,
    photos: note.photos.map((photo) => ({
      ...photo,
      url: `/api/notes/${encodeURIComponent(note.id)}/photos/${encodeURIComponent(photo.id)}`,
    })),
    videos: note.videos.map((video) => ({
      ...video,
      url: `/api/notes/${encodeURIComponent(note.id)}/videos/${encodeURIComponent(video.id)}`,
    })),
    expectedVideos: note.expectedVideos,
    videoAudioStitched: note.videoAudioStitched,
    expandedSummary: note.expandedSummary,
    expandedTakeaways: note.expandedTakeaways,
  };
}

function noteMemory(profileId?: string) {
  return {
    profileId: activeProfileId(profileId),
    provider: oipForProfile(profileId),
  };
}

export async function listAudioNotes(profileId?: string): Promise<AudioNoteDto[]> {
  const memory = oipForProfile(profileId);
  const ids = await memory.withExclusive(async () => {
    await memory.packages.ensureRoot();
    memory.sqlite.open();
    const fromIndex = memory.sqlite.listAudioNoteEpisodes(500).map((row) => row.id);
    if (fromIndex.length) return fromIndex;
    // Older indexes may only have "audio_note" in search_text, not the dedicated query.
    return memory.sqlite
      .findBySearchSubstring("audio_note", 500)
      .filter((row) => row.record_type === "Episode")
      .map((row) => row.id);
  });
  const notes: AudioNoteDto[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const rev = await memory.resolveRef(id);
    if (!isAudioNoteEpisode(rev)) continue;
    notes.push(toListDto(toDto(audioNoteFromEpisode(rev))));
  }
  notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return notes;
}

export async function getAudioNote(id: string, profileId?: string): Promise<AudioNoteDto | null> {
  const memory = oipForProfile(profileId);
  const rev = await memory.resolveRef(id);
  if (!isAudioNoteEpisode(rev)) return null;
  return toDto(audioNoteFromEpisode(rev));
}

export async function deleteAudioNote(id: string, profileId?: string): Promise<boolean> {
  const note = await getAudioNote(id, profileId);
  if (!note) return false;
  await oipForProfile(profileId).delete(id);
  return true;
}

export async function getNoteReport(
  id: string,
  view: "brief" | "expanded" = "brief",
  profileId?: string,
): Promise<{ markdown: string; filename: string } | null> {
  const note = await getAudioNote(id, profileId);
  if (!note) return null;
  return formatNoteReport(note, { view });
}

export async function locateAudioNoteFile(
  id: string,
  profileId?: string,
): Promise<{ path: string; mimeType: string; filename: string; byteLength: number } | null> {
  const memory = oipForProfile(profileId);
  const rev = await memory.resolveRef(id);
  if (!rev) return null;
  const artifactId =
    (typeof rev.drefs?.sourceArtifact === "string" && rev.drefs.sourceArtifact) ||
    (rev.type === "Artifact" ? rev.id : null);
  if (!artifactId) return null;
  const artifact = (await memory.resolveRef(artifactId)) ?? (rev.type === "Artifact" ? rev : null);
  if (!artifact?.contentHash) return null;
  const absolute = await memory.artifacts.findAbsolute(artifact.contentHash as TaggedHash);
  if (!absolute) return null;
  const info = await stat(absolute);
  return {
    path: absolute,
    mimeType: artifact.mimeType || audioMimeFromFilename(artifact.originalFilename || "recording.m4a"),
    filename: artifact.originalFilename || artifact.name || "recording.m4a",
    byteLength: info.size,
  };
}

export async function readAudioNoteBytes(
  id: string,
  profileId?: string,
): Promise<{ bytes: Buffer; mimeType: string; filename: string } | null> {
  const file = await locateAudioNoteFile(id, profileId);
  if (!file) return null;
  return {
    bytes: await readFile(file.path),
    mimeType: file.mimeType,
    filename: file.filename,
  };
}

export async function getNoteAudioMeta(
  id: string,
  chunkSize: number,
  profileId?: string,
): Promise<{ filename: string; mimeType: string; byteLength: number; totalChunks: number } | null> {
  const file = await locateAudioNoteFile(id, profileId);
  if (!file) return null;
  return {
    filename: file.filename,
    mimeType: file.mimeType,
    byteLength: file.byteLength,
    totalChunks: Math.max(1, Math.ceil(file.byteLength / chunkSize)),
  };
}

export async function getNoteAudioChunk(
  id: string,
  index: number,
  chunkSize: number,
  profileId?: string,
): Promise<{ index: number; data: string; totalChunks: number; byteLength: number } | null> {
  const file = await locateAudioNoteFile(id, profileId);
  if (!file) return null;
  const totalChunks = Math.max(1, Math.ceil(file.byteLength / chunkSize));
  if (!Number.isInteger(index) || index < 0 || index >= totalChunks) {
    throw new Error("Invalid chunk index");
  }
  const start = index * chunkSize;
  const length = Math.min(chunkSize, file.byteLength - start);
  const handle = await open(file.path, "r");
  try {
    const bytes = Buffer.alloc(length);
    const read = await handle.read(bytes, 0, length, start);
    return {
      index,
      data: bytes.subarray(0, read.bytesRead).toString("base64"),
      totalChunks,
      byteLength: file.byteLength,
    };
  } finally {
    await handle.close();
  }
}

async function summarizeFromTranscript(opts: {
  transcript: string;
  template: AudioNoteTemplate;
  attendees: string[];
  photos?: AudioNotePhoto[];
}): Promise<AudioNoteMetadata> {
  const metadata = await summarizeAudioNote({
    text: opts.transcript,
    noteType: opts.template,
    participants: opts.attendees,
    photoContext: formatPhotoContext(opts.photos ?? []),
  });
  if (!metadata.attendees.length && opts.attendees.length) {
    metadata.attendees = opts.attendees;
  }
  if (metadata.template === "freeform" && opts.template !== "freeform") {
    metadata.template = opts.template;
  }
  return metadata;
}

async function resolveNoteProjectIds(opts: {
  projectId?: string;
  projectIds?: string[];
}): Promise<string[] | undefined> {
  if (opts.projectIds?.length) return opts.projectIds;
  if (opts.projectId?.trim()) return [opts.projectId.trim()];
  const settings = await loadDesktopSettings().catch(() => null);
  const projectId = settings?.chatMemoryScope?.projectId?.trim();
  return projectId ? [projectId] : undefined;
}

export async function createNoteFromAudio(opts: {
  bytes: Buffer;
  filename: string;
  mimeType?: string;
  title?: string;
  template?: string;
  attendees?: unknown;
  durationSeconds?: number;
  profileId?: string;
  projectId?: string;
  projectIds?: string[];
}): Promise<AudioNoteDto> {
  const template = templateFromForm(opts.template);
  const attendees = attendeesFromForm(opts.attendees);
  const mimeType = audioMimeFromFilename(opts.filename, opts.mimeType);
  const transcribed = await transcribeAudioNote({
    bytes: opts.bytes,
    filename: opts.filename,
    mimeType,
  });
  const metadata = await summarizeFromTranscript({
    transcript: transcribed.text,
    template,
    attendees,
  });
  const title = opts.title?.trim() || metadata.summary.slice(0, 80) || opts.filename.replace(/\.[^.]+$/, "");
  const result = await ingestAudioNote({
    filename: opts.filename,
    bytes: opts.bytes,
    mimeType,
    title,
    transcript: transcribed.text,
    metadata,
    durationSeconds: opts.durationSeconds ?? transcribed.durationSeconds ?? undefined,
    projectIds: await resolveNoteProjectIds(opts),
    ...noteMemory(opts.profileId),
  });
  const note = await getAudioNote(result.episodeId, opts.profileId);
  if (!note) throw new Error("Note ingest succeeded but the episode could not be read");
  return note;
}

export async function queueNoteFromAudio(opts: {
  bytes: Buffer;
  filename: string;
  mimeType?: string;
  title?: string;
  template?: string;
  attendees?: unknown;
  durationSeconds?: number;
  expectedVideos?: number;
  expectedAsides?: number;
  profileId?: string;
  projectId?: string;
  projectIds?: string[];
}): Promise<{ job: NoteJob; note: AudioNoteDto }> {
  const template = templateFromForm(opts.template);
  const attendees = attendeesFromForm(opts.attendees);
  const mimeType = audioMimeFromFilename(opts.filename, opts.mimeType);
  const durationSeconds =
    opts.durationSeconds ?? (await probeAudioDurationSeconds(opts.bytes, opts.filename)) ?? undefined;
  const projectIds = await resolveNoteProjectIds(opts);
  const started = await beginAudioNote({
    filename: opts.filename,
    bytes: opts.bytes,
    mimeType,
    title: opts.title?.trim() || opts.filename.replace(/\.[^.]+$/, ""),
    template,
    attendees,
    durationSeconds,
    expectedVideos: opts.expectedVideos,
    expectedAsides: opts.expectedAsides,
    projectIds,
    ...noteMemory(opts.profileId),
  });
  const job = createNoteJob(started.episodeId);
  const note = await getAudioNote(started.episodeId, opts.profileId);
  if (!note) throw new Error("Note stub was not created");
  const { enqueueNoteWork } = await import("./queue.js");
  enqueueNoteWork({
    priority: "interactive",
    source: "ui",
    noteId: started.episodeId,
    jobId: job.id,
    filename: opts.filename,
    mimeType,
    title: opts.title,
    template,
    attendees,
    durationSeconds,
    expectedVideos: opts.expectedVideos,
    expectedAsides: opts.expectedAsides,
    projectIds,
    profileId: opts.profileId,
  });
  return { job, note: { ...note, jobId: job.id } };
}

export async function resumeInterruptedNoteJobs(profileId?: string): Promise<void> {
  const { enqueueNoteWork, listNoteWork, loadNoteQueue, pumpNoteWorker } = await import("./queue.js");
  await loadNoteQueue();
  const already = new Set(listNoteWork().map((item) => item.jobId).filter(Boolean));
  const interrupted = listNoteJobs().filter((job) => job.status === "queued" || job.status === "processing");
  for (const job of interrupted) {
    if (already.has(job.id)) continue;
    const current = await getAudioNote(job.noteId, profileId).catch(() => null);
    const file = await readAudioNoteBytes(job.noteId, profileId).catch(() => null);
    if (!current || !file) {
      updateNoteJob(job.id, {
        status: "failed",
        error: "Audio missing after restart",
        message: "Failed",
      });
      continue;
    }
    console.log(`[notes] Resuming ${job.status} job ${job.id} for ${current.title}`);
    enqueueNoteWork({
      priority: "interactive",
      source: "resume",
      noteId: job.noteId,
      jobId: job.id,
      filename: file.filename,
      mimeType: file.mimeType,
      title: current.title,
      template: current.template,
      attendees: current.attendees.map((a) => a.name),
      durationSeconds: current.durationSeconds ?? undefined,
      expectedVideos: current.expectedVideos,
      profileId,
    });
  }
  await pumpNoteWorker();
}

export async function retryNoteDetails(id: string, profileId?: string): Promise<AudioNoteDto> {
  const current = await getAudioNote(id, profileId);
  if (!current) throw new Error("Note not found");
  if (!current.transcript.trim()) throw new Error("Note has no transcript to summarize");
  const metadata = await summarizeFromTranscript({
    transcript: current.transcript,
    template: current.template,
    attendees: current.attendees.map((a) => a.name),
    photos: current.photos,
  });
  await completeAudioNote({
    episodeId: id,
    transcript: current.transcript,
    metadata,
    title: current.title,
    writeObservations: false,
    ...noteMemory(profileId),
  });
  const next = await getAudioNote(id, profileId);
  if (!next) throw new Error("Note disappeared after retry");
  return next;
}

export async function expandNoteDetails(id: string, profileId?: string): Promise<AudioNoteDto> {
  const current = await getAudioNote(id, profileId);
  if (!current) throw new Error("Note not found");
  if (!current.transcript.trim()) throw new Error("Note has no transcript to expand");
  if (!current.summary.trim() && !current.takeaways.length) {
    throw new Error("Generate the brief summary first, then expand it.");
  }
  const expanded = await expandAudioNote({
    text: current.transcript,
    noteType: current.template,
    participants: current.attendees.map((a) => a.name),
    photoContext: formatPhotoContext(current.photos),
    briefSummary: current.summary,
    briefTakeaways: current.takeaways,
  });
  if (!expanded.summary.trim() && !expanded.takeaways.length) {
    throw new Error("Expansion returned an empty summary.");
  }
  await updateAudioNoteExpanded({
    episodeId: id,
    summary: expanded.summary,
    takeaways: expanded.takeaways,
    ...noteMemory(profileId),
  });
  const next = await getAudioNote(id, profileId);
  if (!next) throw new Error("Note disappeared after expand");
  return next;
}

export interface NoteDetailsPatch {
  title?: string;
  summary?: string;
  takeaways?: string[];
  nextSteps?: Array<{ text: string; assignee?: string; dueDate?: string }>;
  openQuestions?: string[];
  attendees?: unknown;
  location?: string | null;
  template?: string;
  expandedSummary?: string | null;
  expandedTakeaways?: string[];
}

export async function updateNoteDetails(
  id: string,
  patch: NoteDetailsPatch,
  profileId?: string,
): Promise<AudioNoteDto> {
  const current = await getAudioNote(id, profileId);
  if (!current) throw new Error("Note not found");
  const attendees =
    patch.attendees === undefined ? current.attendees.map((a) => a.name) : attendeesFromForm(patch.attendees);
  const metadata: AudioNoteMetadata = {
    summary: patch.summary !== undefined ? patch.summary.trim() : current.summary,
    takeaways: patch.takeaways ?? current.takeaways,
    nextSteps: patch.nextSteps ?? current.nextSteps,
    openQuestions: patch.openQuestions ?? current.openQuestions,
    attendees,
    template: patch.template ? templateFromForm(patch.template) : current.template,
    location:
      patch.location === undefined ? current.location ?? undefined : patch.location?.trim() || undefined,
  };
  await patchAudioNoteDetails({
    episodeId: id,
    title: patch.title?.trim() || current.title,
    metadata,
    ...(patch.expandedSummary !== undefined || patch.expandedTakeaways !== undefined
      ? {
          expandedSummary: patch.expandedSummary ?? current.expandedSummary ?? "",
          expandedTakeaways: patch.expandedTakeaways ?? current.expandedTakeaways,
        }
      : {}),
    ...noteMemory(profileId),
  });
  return {
    ...current,
    title: patch.title?.trim() || current.title,
    template: metadata.template,
    summary: metadata.summary,
    takeaways: metadata.takeaways,
    nextSteps: metadata.nextSteps,
    openQuestions: metadata.openQuestions,
    attendees: attendees.map((name) => ({ name })),
    location: metadata.location ?? null,
    expandedSummary:
      patch.expandedSummary !== undefined
        ? (patch.expandedSummary ?? "").trim() || null
        : current.expandedSummary,
    expandedTakeaways: patch.expandedTakeaways ?? current.expandedTakeaways,
    updatedAt: new Date().toISOString(),
  };
}

export async function briefNoteMe(
  id: string,
  opts?: { view?: "brief" | "expanded"; profileId?: string },
): Promise<{
  speech: string;
  hash: string;
  audioUrl: string;
  mimeType: string;
  byteLength: number;
}> {
  const current = await getAudioNote(id, opts?.profileId);
  if (!current) throw new Error("Note not found");
  if (current.processingStatus !== "completed") {
    throw new Error("Wait until the note finishes analyzing.");
  }
  const useExpanded =
    opts?.view === "expanded" &&
    Boolean((current.expandedSummary || "").trim() || current.expandedTakeaways.length);
  const speech = formatNoteForSpeech({
    title: current.title,
    summary: useExpanded ? current.expandedSummary : current.summary,
    takeaways: useExpanded ? current.expandedTakeaways : current.takeaways,
    nextSteps: current.nextSteps,
    openQuestions: current.openQuestions,
    attendees: current.attendees,
    location: current.location,
  });
  if (!speech.trim()) throw new Error("There's nothing to brief on that note yet.");
  const hash = speechHash(speech);
  let file = await readNoteBriefAudio(id, hash, opts?.profileId);
  if (!file) {
    const bytes = await synthesizeNoteBriefMp3(speech);
    await writeNoteBriefAudio(id, speech, bytes, opts?.profileId);
    file = await readNoteBriefAudio(id, hash, opts?.profileId);
  }
  if (!file) throw new Error("Couldn't save the briefing audio.");
  return {
    speech,
    hash,
    audioUrl: `/api/notes/${encodeURIComponent(id)}/brief-me/audio?hash=${encodeURIComponent(hash)}`,
    mimeType: file.mimeType,
    byteLength: file.byteLength,
  };
}

export { briefAudioPath, getNoteBriefAudioChunk, getNoteBriefAudioMeta, NOTE_BRIEF_CHUNK_BYTES, readNoteBriefAudio };

export async function retryNoteTranscript(id: string, profileId?: string): Promise<NoteJob> {
  const current = await getAudioNote(id, profileId);
  if (!current) throw new Error("Note not found");
  const file = await readAudioNoteBytes(id, profileId);
  if (!file) throw new Error("Original audio is not available");
  await updateAudioNoteProgress({
    episodeId: id,
    transcript: current.transcript || "[Retrying transcription…]",
    processingStatus: "processing",
    durationSeconds: current.durationSeconds ?? undefined,
    ...noteMemory(profileId),
  }).catch(() => undefined);
  const job = createNoteJob(id);
  const { enqueueNoteWork } = await import("./queue.js");
  enqueueNoteWork({
    priority: "interactive",
    source: "retry",
    noteId: id,
    jobId: job.id,
    filename: file.filename,
    mimeType: file.mimeType,
    title: current.title,
    template: current.template,
    attendees: current.attendees.map((a) => a.name),
    durationSeconds: current.durationSeconds ?? undefined,
    expectedVideos: current.expectedVideos,
    profileId,
  });
  return job;
}

export async function waitForNotePhotoAnalyses(
  id: string,
  timeoutMs = 90_000,
  profileId?: string,
): Promise<AudioNoteDto | null> {
  const deadline = Date.now() + timeoutMs;
  let current = await getAudioNote(id, profileId);
  while (current) {
    const pending = current.photos.some((photo) => photo.analysisStatus === "pending");
    if (!pending) return current;
    if (Date.now() >= deadline) return current;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    current = await getAudioNote(id, profileId);
  }
  return current;
}

function toPhotoAnalysis(analysis: Awaited<ReturnType<typeof analyzePhoto>>) {
  return {
    summary: analysis.summary,
    fullText: analysis.fullText,
    handwrittenNotes: analysis.handwrittenNotes,
    names: analysis.names,
    dates: analysis.dates,
    places: analysis.places,
    objects: analysis.objects,
    documentType: analysis.documentType,
    backend: analysis.backend,
    model: analysis.model,
  };
}

async function analyzeAttachedNotePhoto(opts: {
  noteId: string;
  photoId: string;
  filename: string;
  bytes: Buffer;
  mimeType?: string;
  profileId?: string;
}): Promise<void> {
  try {
    const analysis = await analyzePhoto({
      filename: opts.filename,
      bytes: opts.bytes,
      mimeType: opts.mimeType,
    });
    await updateAudioNotePhoto({
      episodeId: opts.noteId,
      photoId: opts.photoId,
      analysis: toPhotoAnalysis(analysis),
      analysisStatus: "completed",
      ...noteMemory(opts.profileId),
    });
    const current = await getAudioNote(opts.noteId, opts.profileId);
    if (current?.processingStatus === "completed" && current.transcript.trim()) {
      await retryNoteDetails(opts.noteId, opts.profileId).catch((err) => {
        console.error("[notes] photo re-summarize failed:", err);
      });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await updateAudioNotePhoto({
      episodeId: opts.noteId,
      photoId: opts.photoId,
      analysisStatus: "failed",
      analysisError: message,
      ...noteMemory(opts.profileId),
    }).catch(() => undefined);
  }
}

export async function attachNotePhoto(opts: {
  noteId: string;
  bytes: Buffer;
  filename: string;
  mimeType?: string;
  offsetSeconds: number;
  capturedAt?: string;
  sourceVideoId?: string;
  profileId?: string;
}): Promise<AudioNotePhotoDto> {
  const current = await getAudioNote(opts.noteId, opts.profileId);
  if (!current) throw new Error("Note not found");
  if (opts.bytes.length === 0) throw new Error("image is required");
  if (opts.bytes.length > 8 * 1024 * 1024) throw new Error("image is larger than 8 MB");

  const photo = await attachAudioNotePhoto({
    episodeId: opts.noteId,
    filename: opts.filename,
    bytes: opts.bytes,
    mimeType: opts.mimeType,
    offsetSeconds: opts.offsetSeconds,
    capturedAt: opts.capturedAt,
    analysisStatus: "pending",
    sourceVideoId: opts.sourceVideoId,
    ...noteMemory(opts.profileId),
  });

  void analyzeAttachedNotePhoto({
    noteId: opts.noteId,
    photoId: photo.id,
    filename: opts.filename,
    bytes: opts.bytes,
    mimeType: opts.mimeType,
    profileId: opts.profileId,
  });

  const next = await getAudioNote(opts.noteId, opts.profileId);
  const dto = next?.photos.find((item) => item.id === photo.id);
  if (!dto) {
    return {
      ...photo,
      url: `/api/notes/${encodeURIComponent(opts.noteId)}/photos/${encodeURIComponent(photo.id)}`,
    };
  }
  return dto;
}

export async function locateNotePhoto(
  noteId: string,
  photoId: string,
  profileId?: string,
): Promise<{ path: string; mimeType: string; filename: string; byteLength: number } | null> {
  const note = await getAudioNote(noteId, profileId);
  const photo = note?.photos.find((item) => item.id === photoId || item.artifactId === photoId);
  if (!photo) return null;
  const memory = oipForProfile(profileId);
  const artifact = await memory.resolveRef(photo.artifactId);
  if (!artifact?.contentHash) return null;
  const absolute = await memory.artifacts.findAbsolute(artifact.contentHash as TaggedHash);
  if (!absolute) return null;
  const info = await stat(absolute);
  return {
    path: absolute,
    mimeType: photo.mimeType || artifact.mimeType || "image/jpeg",
    filename: photo.filename || artifact.originalFilename || "note-still.jpg",
    byteLength: info.size,
  };
}

export async function readNotePhotoBytes(
  noteId: string,
  photoId: string,
  profileId?: string,
): Promise<{ bytes: Buffer; mimeType: string; filename: string } | null> {
  const file = await locateNotePhoto(noteId, photoId, profileId);
  if (!file) return null;
  return {
    bytes: await readFile(file.path),
    mimeType: file.mimeType,
    filename: file.filename,
  };
}

export async function getNotePhotoMeta(
  noteId: string,
  photoId: string,
  chunkSize: number,
  profileId?: string,
): Promise<{ filename: string; mimeType: string; byteLength: number; totalChunks: number } | null> {
  const file = await locateNotePhoto(noteId, photoId, profileId);
  if (!file) return null;
  return {
    filename: file.filename,
    mimeType: file.mimeType,
    byteLength: file.byteLength,
    totalChunks: Math.max(1, Math.ceil(file.byteLength / chunkSize)),
  };
}

export async function getNotePhotoChunk(
  noteId: string,
  photoId: string,
  index: number,
  chunkSize: number,
  profileId?: string,
): Promise<{ index: number; data: string; totalChunks: number; byteLength: number } | null> {
  const file = await locateNotePhoto(noteId, photoId, profileId);
  if (!file) return null;
  const totalChunks = Math.max(1, Math.ceil(file.byteLength / chunkSize));
  if (!Number.isInteger(index) || index < 0 || index >= totalChunks) {
    throw new Error("Invalid chunk index");
  }
  const start = index * chunkSize;
  const length = Math.min(chunkSize, file.byteLength - start);
  const handle = await open(file.path, "r");
  try {
    const bytes = Buffer.alloc(length);
    const read = await handle.read(bytes, 0, length, start);
    return {
      index,
      data: bytes.subarray(0, read.bytesRead).toString("base64"),
      totalChunks,
      byteLength: file.byteLength,
    };
  } finally {
    await handle.close();
  }
}

export async function waitForExpectedVideos(
  id: string,
  expected: number,
  timeoutMs = 120_000,
  profileId?: string,
): Promise<AudioNoteDto | null> {
  if (expected <= 0) return getAudioNote(id, profileId);
  const deadline = Date.now() + timeoutMs;
  let current = await getAudioNote(id, profileId);
  while (current) {
    if (current.videos.length >= expected) return current;
    if (Date.now() >= deadline) return current;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    current = await getAudioNote(id, profileId);
  }
  return current;
}

export async function waitForExpectedAsides(
  id: string,
  expected: number,
  timeoutMs = 120_000,
  profileId?: string,
): Promise<AudioNoteAside[]> {
  if (expected <= 0) return [];
  const deadline = Date.now() + timeoutMs;
  let current = await loadAudioNoteAsides({ episodeId: id, ...noteMemory(profileId) });
  while (current.length < expected && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    current = await loadAudioNoteAsides({ episodeId: id, ...noteMemory(profileId) });
  }
  return current;
}

export async function attachNoteAsides(opts: {
  noteId: string;
  asides: AudioNoteAside[];
  profileId?: string;
}): Promise<AudioNoteAside[]> {
  const current = await getAudioNote(opts.noteId, opts.profileId);
  if (!current) throw new Error("Note not found");
  return saveAudioNoteAsides({
    episodeId: opts.noteId,
    asides: opts.asides,
    ...noteMemory(opts.profileId),
  });
}

export async function stitchNoteVideosIntoAudio(
  noteId: string,
  profileId?: string,
  extraClips: Array<{
    bytes: Buffer;
    filename: string;
    offsetSeconds: number;
    durationSeconds: number;
    audioFileOffsetSeconds?: number;
  }> = [],
): Promise<boolean> {
  const note = await getAudioNote(noteId, profileId);
  if (!note || note.videoAudioStitched || (!note.videos.length && !extraClips.length)) return false;
  const audio = await readAudioNoteBytes(noteId, profileId);
  if (!audio) return false;
  const clips = [...extraClips];
  for (const video of note.videos) {
    const file = await readNoteVideoBytes(noteId, video.id, profileId);
    if (!file) continue;
    clips.push({
      bytes: file.bytes,
      filename: file.filename,
      offsetSeconds: video.offsetSeconds,
      durationSeconds: video.durationSeconds,
      audioFileOffsetSeconds: video.audioFileOffsetSeconds,
    });
  }
  if (!clips.length) return false;
  const stitched = await stitchVideoAudioClips({
    noteBytes: audio.bytes,
    noteFilename: audio.filename,
    clips,
  });
  if (!stitched) return false;
  await replaceAudioNoteFile({
    episodeId: noteId,
    bytes: stitched.bytes,
    filename: stitched.filename,
    mimeType: stitched.mimeType,
    durationSeconds: stitched.durationSeconds ?? undefined,
    videoAudioStitched: true,
    ...noteMemory(profileId),
  });
  return true;
}

export async function attachNoteVideo(opts: {
  noteId: string;
  bytes: Buffer;
  filename: string;
  mimeType?: string;
  offsetSeconds: number;
  durationSeconds: number;
  audioFileOffsetSeconds?: number;
  capturedAt?: string;
  profileId?: string;
}): Promise<AudioNoteVideoDto> {
  const current = await getAudioNote(opts.noteId, opts.profileId);
  if (!current) throw new Error("Note not found");
  if (opts.bytes.length === 0) throw new Error("video is required");
  if (opts.bytes.length > 300 * 1024 * 1024) throw new Error("video is larger than 300 MB");

  const video = await attachAudioNoteVideo({
    episodeId: opts.noteId,
    filename: opts.filename,
    bytes: opts.bytes,
    mimeType: opts.mimeType,
    offsetSeconds: opts.offsetSeconds,
    durationSeconds: opts.durationSeconds,
    audioFileOffsetSeconds: opts.audioFileOffsetSeconds,
    capturedAt: opts.capturedAt,
    ...noteMemory(opts.profileId),
  });

  const alreadyHasFrame = current.photos.some(
    (photo) =>
      photo.sourceVideoId === video.id ||
      Math.abs(photo.offsetSeconds - video.offsetSeconds) <= 1,
  );
  if (!alreadyHasFrame) {
    const frame = await extractVideoFirstFrame(opts.bytes, opts.filename);
    if (frame) {
      await attachNotePhoto({
        noteId: opts.noteId,
        bytes: frame.bytes,
        filename: `video-frame-${Date.now()}.jpg`,
        mimeType: frame.mimeType,
        offsetSeconds: opts.offsetSeconds,
        capturedAt: opts.capturedAt,
        profileId: opts.profileId,
      }).catch((err) => {
        console.warn("[notes] video first-frame analysis failed:", err);
      });
    }
  }

  const next = await getAudioNote(opts.noteId, opts.profileId);
  const dto = next?.videos.find((item) => item.id === video.id);
  if (!dto) {
    return {
      ...video,
      url: `/api/notes/${encodeURIComponent(opts.noteId)}/videos/${encodeURIComponent(video.id)}`,
    };
  }
  return dto;
}

export async function locateNoteVideo(
  noteId: string,
  videoId: string,
  profileId?: string,
): Promise<{ path: string; mimeType: string; filename: string; byteLength: number } | null> {
  const note = await getAudioNote(noteId, profileId);
  const video = note?.videos.find((item) => item.id === videoId || item.artifactId === videoId);
  if (!video) return null;
  const memory = oipForProfile(profileId);
  const artifact = await memory.resolveRef(video.artifactId);
  if (!artifact?.contentHash) return null;
  const absolute = await memory.artifacts.findAbsolute(artifact.contentHash as TaggedHash);
  if (!absolute) return null;
  const info = await stat(absolute);
  return {
    path: absolute,
    mimeType: video.mimeType || artifact.mimeType || "video/mp4",
    filename: video.filename || artifact.originalFilename || "note-video.mp4",
    byteLength: info.size,
  };
}

export async function readNoteVideoBytes(
  noteId: string,
  videoId: string,
  profileId?: string,
): Promise<{ bytes: Buffer; mimeType: string; filename: string } | null> {
  const file = await locateNoteVideo(noteId, videoId, profileId);
  if (!file) return null;
  return {
    bytes: await readFile(file.path),
    mimeType: file.mimeType,
    filename: file.filename,
  };
}

export async function getNoteVideoMeta(
  noteId: string,
  videoId: string,
  chunkSize: number,
  profileId?: string,
): Promise<{ filename: string; mimeType: string; byteLength: number; totalChunks: number } | null> {
  const file = await locateNoteVideo(noteId, videoId, profileId);
  if (!file) return null;
  return {
    filename: file.filename,
    mimeType: file.mimeType,
    byteLength: file.byteLength,
    totalChunks: Math.max(1, Math.ceil(file.byteLength / chunkSize)),
  };
}

export async function getNoteVideoChunk(
  noteId: string,
  videoId: string,
  index: number,
  chunkSize: number,
  profileId?: string,
): Promise<{ index: number; data: string; totalChunks: number; byteLength: number } | null> {
  const file = await locateNoteVideo(noteId, videoId, profileId);
  if (!file) return null;
  const totalChunks = Math.max(1, Math.ceil(file.byteLength / chunkSize));
  if (!Number.isInteger(index) || index < 0 || index >= totalChunks) {
    throw new Error("Invalid chunk index");
  }
  const start = index * chunkSize;
  const length = Math.min(chunkSize, file.byteLength - start);
  const handle = await open(file.path, "r");
  try {
    const bytes = Buffer.alloc(length);
    const read = await handle.read(bytes, 0, length, start);
    return {
      index,
      data: bytes.subarray(0, read.bytesRead).toString("base64"),
      totalChunks,
      byteLength: file.byteLength,
    };
  } finally {
    await handle.close();
  }
}

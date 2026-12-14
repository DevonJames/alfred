import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { activeProfileId, oipRootForProfile } from "../oip-memory.js";
import { attachNoteVideo, type AudioNoteVideoDto } from "./service.js";
import { NOTE_UPLOAD_CHUNK_BYTES } from "./uploads.js";

export type NoteVideoUploadStatus = "uploading" | "assembling" | "completed" | "failed";

export interface NoteVideoUpload {
  id: string;
  noteId: string;
  filename: string;
  mimeType: string;
  byteLength: number;
  offsetSeconds: number;
  durationSeconds: number;
  audioFileOffsetSeconds: number;
  capturedAt?: string;
  chunkSize: number;
  totalChunks: number;
  received: number[];
  status: NoteVideoUploadStatus;
  videoId?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

function uploadsRoot(profileId?: string): string {
  return path.join(oipRootForProfile(activeProfileId(profileId)), "indexes", "audio-video-uploads");
}

function sessionDir(id: string, profileId?: string): string {
  return path.join(uploadsRoot(profileId), id);
}

function metaPath(id: string, profileId?: string): string {
  return path.join(sessionDir(id, profileId), "meta.json");
}

function chunkPath(id: string, index: number, profileId?: string): string {
  return path.join(sessionDir(id, profileId), `chunk-${String(index).padStart(5, "0")}`);
}

async function readMeta(id: string, profileId?: string): Promise<NoteVideoUpload | null> {
  try {
    const raw = await readFile(metaPath(id, profileId), "utf8");
    return JSON.parse(raw) as NoteVideoUpload;
  } catch {
    return null;
  }
}

async function writeMeta(upload: NoteVideoUpload, profileId?: string): Promise<NoteVideoUpload> {
  const next = { ...upload, updatedAt: new Date().toISOString() };
  await mkdir(sessionDir(next.id, profileId), { recursive: true });
  await writeFile(metaPath(next.id, profileId), JSON.stringify(next, null, 2));
  return next;
}

export async function createNoteVideoUpload(opts: {
  noteId: string;
  filename: string;
  mimeType?: string;
  byteLength: number;
  offsetSeconds: number;
  durationSeconds: number;
  audioFileOffsetSeconds?: number;
  capturedAt?: string;
  profileId?: string;
}): Promise<NoteVideoUpload> {
  const byteLength = Math.floor(Number(opts.byteLength));
  if (!Number.isFinite(byteLength) || byteLength <= 0) {
    throw new Error("byteLength is required");
  }
  if (byteLength > 300 * 1024 * 1024) {
    throw new Error("video is larger than 300 MB");
  }
  const now = new Date().toISOString();
  const upload: NoteVideoUpload = {
    id: crypto.randomUUID(),
    noteId: opts.noteId,
    filename: opts.filename.trim() || `note-video-${Date.now()}.mp4`,
    mimeType: opts.mimeType?.trim() || "video/mp4",
    byteLength,
    offsetSeconds: Math.max(0, opts.offsetSeconds || 0),
    durationSeconds: Math.max(0, opts.durationSeconds || 0),
    audioFileOffsetSeconds: Math.max(0, opts.audioFileOffsetSeconds ?? opts.offsetSeconds ?? 0),
    capturedAt: opts.capturedAt,
    chunkSize: NOTE_UPLOAD_CHUNK_BYTES,
    totalChunks: Math.max(1, Math.ceil(byteLength / NOTE_UPLOAD_CHUNK_BYTES)),
    received: [],
    status: "uploading",
    createdAt: now,
    updatedAt: now,
  };
  return writeMeta(upload, opts.profileId);
}

export async function getNoteVideoUpload(id: string, profileId?: string): Promise<NoteVideoUpload | null> {
  return readMeta(id, profileId);
}

export async function putNoteVideoChunk(opts: {
  id: string;
  index: number;
  data: string;
  profileId?: string;
}): Promise<NoteVideoUpload> {
  const upload = await readMeta(opts.id, opts.profileId);
  if (!upload) throw new Error("Upload not found");
  if (upload.status === "completed") return upload;
  if (upload.status !== "uploading") throw new Error("Upload is no longer accepting chunks");
  const index = Math.floor(Number(opts.index));
  if (!Number.isInteger(index) || index < 0 || index >= upload.totalChunks) {
    throw new Error("Invalid chunk index");
  }
  const bytes = Buffer.from(opts.data.replace(/\s+/g, ""), "base64");
  if (!bytes.length) throw new Error("Chunk is empty");
  const expected =
    index === upload.totalChunks - 1
      ? upload.byteLength - upload.chunkSize * (upload.totalChunks - 1)
      : upload.chunkSize;
  if (bytes.length !== expected) {
    throw new Error(`Chunk ${index} was ${bytes.length} bytes, expected ${expected}`);
  }
  await mkdir(sessionDir(upload.id, opts.profileId), { recursive: true });
  await writeFile(chunkPath(upload.id, index, opts.profileId), bytes);
  if (!upload.received.includes(index)) {
    upload.received = [...upload.received, index].sort((a, b) => a - b);
  }
  return writeMeta(upload, opts.profileId);
}

async function assembleBytes(upload: NoteVideoUpload, profileId?: string): Promise<Buffer> {
  const parts: Buffer[] = [];
  for (let index = 0; index < upload.totalChunks; index += 1) {
    if (!upload.received.includes(index)) {
      throw new Error(`Missing chunk ${index}`);
    }
    parts.push(await readFile(chunkPath(upload.id, index, profileId)));
  }
  const bytes = Buffer.concat(parts);
  if (bytes.length !== upload.byteLength) {
    throw new Error(`Assembled ${bytes.length} bytes, expected ${upload.byteLength}`);
  }
  return bytes;
}

export async function completeNoteVideoUpload(
  id: string,
  profileId?: string,
): Promise<{ upload: NoteVideoUpload; video: AudioNoteVideoDto }> {
  const upload = await readMeta(id, profileId);
  if (!upload) throw new Error("Upload not found");
  if (upload.status === "completed" && upload.videoId) {
    const { getAudioNote } = await import("./service.js");
    const note = await getAudioNote(upload.noteId, profileId);
    const video = note?.videos.find((item) => item.id === upload.videoId);
    if (video) return { upload, video };
  }
  if (upload.received.length !== upload.totalChunks) {
    throw new Error(`Upload is incomplete (${upload.received.length}/${upload.totalChunks} chunks)`);
  }
  await writeMeta({ ...upload, status: "assembling" }, profileId);
  try {
    const bytes = await assembleBytes(upload, profileId);
    const video = await attachNoteVideo({
      noteId: upload.noteId,
      bytes,
      filename: upload.filename,
      mimeType: upload.mimeType,
      offsetSeconds: upload.offsetSeconds,
      durationSeconds: upload.durationSeconds,
      audioFileOffsetSeconds: upload.audioFileOffsetSeconds,
      capturedAt: upload.capturedAt,
      profileId,
    });
    for (let index = 0; index < upload.totalChunks; index += 1) {
      await rm(chunkPath(upload.id, index, profileId), { force: true }).catch(() => undefined);
    }
    const completed = await writeMeta(
      { ...upload, status: "completed", videoId: video.id, error: undefined },
      profileId,
    );
    return { upload: completed, video };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await writeMeta({ ...upload, status: "failed", error: message }, profileId);
    throw err;
  }
}

import type { AudioNoteAside } from "@alfred/memory";
import type { Context } from "hono";
import {
  attachNoteAsides,
  attachNotePhoto,
  attachNoteVideo,
  briefNoteMe,
  createNoteFromAudio,
  getAudioNote,
  getNoteReport,
  getNoteAudioChunk,
  getNoteAudioMeta,
  getNoteBriefAudioChunk,
  getNoteBriefAudioMeta,
  getNotePhotoChunk,
  getNotePhotoMeta,
  getNoteVideoChunk,
  getNoteVideoMeta,
  listAudioNotes,
  NOTE_BRIEF_CHUNK_BYTES,
  queueNoteFromAudio,
  readAudioNoteBytes,
  readNoteBriefAudio,
  readNotePhotoBytes,
  readNoteVideoBytes,
  expandNoteDetails,
  retryNoteDetails,
  retryNoteTranscript,
  updateNoteDetails,
  type NoteDetailsPatch,
} from "./service.js";
import { classifyAsideSignoff } from "./aside-signoff.js";
import { getNoteJob } from "./jobs.js";
import {
  NOTE_UPLOAD_CHUNK_BYTES,
  createNoteUpload,
  getNoteUpload,
  putNoteChunk,
  requestCompleteNoteUpload,
} from "./uploads.js";
import {
  completeNoteVideoUpload,
  createNoteVideoUpload,
  getNoteVideoUpload,
  putNoteVideoChunk,
} from "./video-uploads.js";

export async function audioForm(c: Context): Promise<{
  bytes: Buffer;
  filename: string;
  mimeType?: string;
  title?: string;
  template?: string;
  attendees?: unknown;
  durationSeconds?: number;
  expectedVideos?: number;
  expectedAsides?: number;
  projectId?: string;
}> {
  const form = await c.req.parseBody({ all: true });
  const file = form.audio ?? form.file;
  if (!file || typeof file !== "object" || !("arrayBuffer" in file)) {
    throw new Error("audio file is required");
  }
  const uploaded = file as File;
  const durationRaw = typeof form.durationSeconds === "string" ? Number(form.durationSeconds) : NaN;
  const expectedRaw = typeof form.expectedVideos === "string" ? Number(form.expectedVideos) : NaN;
  const asidesRaw = typeof form.expectedAsides === "string" ? Number(form.expectedAsides) : NaN;
  return {
    bytes: Buffer.from(await uploaded.arrayBuffer()),
    filename: uploaded.name || "recording.m4a",
    mimeType: uploaded.type || undefined,
    title: typeof form.title === "string" ? form.title : undefined,
    template: typeof form.template === "string" ? form.template : undefined,
    attendees: typeof form.attendees === "string" ? form.attendees : form.attendees,
    durationSeconds: Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : undefined,
    expectedVideos: Number.isFinite(expectedRaw) && expectedRaw > 0 ? Math.round(expectedRaw) : undefined,
    expectedAsides: Number.isFinite(asidesRaw) && asidesRaw > 0 ? Math.round(asidesRaw) : undefined,
    projectId: typeof form.projectId === "string" && form.projectId.trim() ? form.projectId.trim() : undefined,
  };
}

export async function handleListNotes(c: Context) {
  try {
    const notes = await listAudioNotes();
    return c.json({ notes });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[notes] list failed:", message);
    return c.json({ error: message }, 500);
  }
}

export async function handleGetNote(c: Context) {
  const id = c.req.param("id") ?? "";
  if (!id) return c.json({ error: "Note not found" }, 404);
  const note = await getAudioNote(id);
  if (!note) return c.json({ error: "Note not found" }, 404);
  return c.json({ note });
}

export async function handleNoteReport(c: Context) {
  const id = c.req.param("id") ?? "";
  if (!id) return c.json({ error: "Note not found" }, 404);
  const view = c.req.query("view") === "expanded" ? "expanded" : "brief";
  const report = await getNoteReport(id, view);
  if (!report) return c.json({ error: "Note not found" }, 404);
  const filename = report.filename.replace(/[\r\n"]/g, "");
  const ascii = filename.replace(/[^\x20-\x7E]/g, "_");
  return c.body(report.markdown, 200, {
    "Content-Type": "text/markdown; charset=utf-8",
    "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    "Cache-Control": "no-store",
  });
}

export async function handleGetJob(c: Context) {
  const jobId = c.req.param("jobId") ?? "";
  const job = getNoteJob(jobId);
  if (!job) return c.json({ error: "Job not found" }, 404);
  return c.json({ job });
}

export async function handleFromAudio(c: Context) {
  try {
    const input = await audioForm(c);
    const note = await createNoteFromAudio(input);
    return c.json({ note });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = message.includes("required") ? 400 : 500;
    return c.json({ error: message }, status);
  }
}

export async function handleFromAudioAsync(c: Context) {
  try {
    const input = await audioForm(c);
    const { job, note } = await queueNoteFromAudio(input);
    return c.json({ job, note });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = message.includes("required") ? 400 : 500;
    return c.json({ error: message }, status);
  }
}

export async function handleRetryDetails(c: Context) {
  try {
    const id = c.req.param("id") ?? "";
    const note = await retryNoteDetails(id);
    return c.json({ note });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, message.includes("not found") ? 404 : 500);
  }
}

export async function handleExpandDetails(c: Context) {
  try {
    const id = c.req.param("id") ?? "";
    const note = await expandNoteDetails(id);
    return c.json({ note });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, message.includes("not found") ? 404 : 500);
  }
}

export async function handleUpdateDetails(c: Context) {
  const started = Date.now();
  try {
    const id = c.req.param("id") ?? "";
    const body = (await c.req.json()) as NoteDetailsPatch;
    const note = await updateNoteDetails(id, body);
    console.log(`[notes] saved ${id} in ${Date.now() - started}ms`);
    // Keep the relay payload small — the editor already has the transcript.
    return c.json({ note: { ...note, transcript: "" } });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[notes] save failed after ${Date.now() - started}ms:`, message);
    return c.json({ error: message }, message.includes("not found") ? 404 : 500);
  }
}

export async function handleBriefMe(c: Context) {
  try {
    const id = c.req.param("id") ?? "";
    const body = (await c.req.json().catch(() => ({}))) as { view?: "brief" | "expanded" };
    const view = body.view === "expanded" || c.req.query("view") === "expanded" ? "expanded" : "brief";
    const brief = await briefNoteMe(id, { view });
    return c.json({ brief });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = message.includes("not found") ? 404 : message.includes("ELEVENLABS") ? 503 : 500;
    return c.json({ error: message }, status);
  }
}

function briefHashFromRequest(c: Context): string {
  return (c.req.query("hash") ?? "").trim();
}

export async function handleBriefAudio(c: Context) {
  const id = c.req.param("id") ?? "";
  const hash = briefHashFromRequest(c);
  if (!hash) return c.json({ error: "hash is required" }, 400);
  const file = await readNoteBriefAudio(id, hash);
  if (!file) return c.json({ error: "Briefing audio not found" }, 404);
  return c.body(Uint8Array.from(file.bytes), 200, {
    "Content-Type": file.mimeType,
    "Content-Disposition": `inline; filename="${file.filename}"`,
    "Cache-Control": "private, max-age=3600",
  });
}

export async function handleBriefAudioMeta(c: Context) {
  const id = c.req.param("id") ?? "";
  const hash = briefHashFromRequest(c);
  if (!hash) return c.json({ error: "hash is required" }, 400);
  const meta = await getNoteBriefAudioMeta(id, hash, NOTE_BRIEF_CHUNK_BYTES);
  if (!meta) return c.json({ error: "Briefing audio not found" }, 404);
  return c.json({ audio: { ...meta, chunkSize: NOTE_BRIEF_CHUNK_BYTES } });
}

export async function handleBriefAudioChunk(c: Context) {
  try {
    const id = c.req.param("id") ?? "";
    const hash = briefHashFromRequest(c);
    const index = Number(c.req.param("index"));
    if (!hash) return c.json({ error: "hash is required" }, 400);
    const chunk = await getNoteBriefAudioChunk(id, hash, index, NOTE_BRIEF_CHUNK_BYTES);
    if (!chunk) return c.json({ error: "Briefing audio not found" }, 404);
    return c.json({ chunk });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, /invalid/i.test(message) ? 400 : 500);
  }
}

export async function handleRetryTranscript(c: Context) {
  try {
    const id = c.req.param("id") ?? "";
    const job = await retryNoteTranscript(id);
    return c.json({ job });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, message.includes("not found") ? 404 : 500);
  }
}

export async function handleCreateUpload(c: Context) {
  try {
    const body = (await c.req.json()) as {
      filename?: string;
      mimeType?: string;
      byteLength?: number;
      contentHash?: string;
      title?: string;
      template?: string;
      attendees?: unknown;
      durationSeconds?: number;
      expectedVideos?: number;
      expectedAsides?: number;
      projectId?: string;
    };
    const upload = await createNoteUpload({
      filename: body.filename || "recording.m4a",
      mimeType: body.mimeType,
      byteLength: Number(body.byteLength),
      contentHash: body.contentHash,
      title: body.title,
      template: body.template,
      attendees: body.attendees,
      durationSeconds: typeof body.durationSeconds === "number" ? body.durationSeconds : undefined,
      expectedVideos: typeof body.expectedVideos === "number" ? body.expectedVideos : undefined,
      expectedAsides: typeof body.expectedAsides === "number" ? body.expectedAsides : undefined,
      projectId: typeof body.projectId === "string" ? body.projectId : undefined,
    });
    return c.json({ upload });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = /required|larger than/i.test(message) ? 400 : 500;
    return c.json({ error: message }, status);
  }
}

export async function handleGetUpload(c: Context) {
  const id = c.req.param("uploadId") ?? "";
  const upload = await getNoteUpload(id);
  if (!upload) return c.json({ error: "Upload not found" }, 404);
  return c.json({ upload });
}

export async function handlePutUploadChunk(c: Context) {
  try {
    const uploadId = c.req.param("uploadId") ?? "";
    const index = Number(c.req.param("index"));
    const body = (await c.req.json()) as { data?: string };
    if (!body.data || typeof body.data !== "string") {
      return c.json({ error: "data is required" }, 400);
    }
    const upload = await putNoteChunk({ id: uploadId, index, data: body.data });
    return c.json({ upload });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = /not found/i.test(message) ? 404 : /invalid|empty|expected/i.test(message) ? 400 : 500;
    return c.json({ error: message }, status);
  }
}

export async function handleCompleteUpload(c: Context) {
  try {
    const id = c.req.param("uploadId") ?? "";
    const upload = await requestCompleteNoteUpload(id);
    if (upload.status === "completed" && upload.noteId) {
      const note = await getAudioNote(upload.noteId);
      if (note) {
        return c.json({ upload, note, job: note.job ?? null });
      }
    }
    return c.json({ upload }, 202);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = /not found/i.test(message) ? 404 : /incomplete/i.test(message) ? 409 : 500;
    return c.json({ error: message }, status);
  }
}

export async function handleAudio(c: Context) {
  const id = c.req.param("id") ?? "";
  const file = await readAudioNoteBytes(id);
  if (!file) return c.json({ error: "Audio not found" }, 404);
  const safeName = file.filename.replace(/[\r\n"]/g, "");
  return c.body(Uint8Array.from(file.bytes), 200, {
    "Content-Type": file.mimeType,
    "Content-Disposition": `inline; filename="${safeName}"`,
    "Cache-Control": "private, max-age=3600",
  });
}

export async function handleAudioMeta(c: Context) {
  const id = c.req.param("id") ?? "";
  const meta = await getNoteAudioMeta(id, NOTE_UPLOAD_CHUNK_BYTES);
  if (!meta) return c.json({ error: "Audio not found" }, 404);
  return c.json({ audio: { ...meta, chunkSize: NOTE_UPLOAD_CHUNK_BYTES } });
}

export async function handleAttachPhoto(c: Context) {
  try {
    const id = c.req.param("id") ?? "";
    const body = (await c.req.json()) as {
      image?: string;
      filename?: string;
      mimeType?: string;
      offsetSeconds?: number;
      capturedAt?: string;
      sourceVideoId?: string;
    };
    if (!body.image || typeof body.image !== "string") {
      return c.json({ error: "image is required" }, 400);
    }
    const bytes = Buffer.from(body.image, "base64");
    if (!bytes.length) return c.json({ error: "image is required" }, 400);
    const offsetRaw = Number(body.offsetSeconds);
    const photo = await attachNotePhoto({
      noteId: id,
      bytes,
      filename: body.filename || `note-still-${Date.now()}.jpg`,
      mimeType: body.mimeType,
      offsetSeconds: Number.isFinite(offsetRaw) ? offsetRaw : 0,
      capturedAt: typeof body.capturedAt === "string" ? body.capturedAt : undefined,
      sourceVideoId: typeof body.sourceVideoId === "string" ? body.sourceVideoId : undefined,
    });
    return c.json({ photo });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = /not found/i.test(message) ? 404 : /required|larger than/i.test(message) ? 400 : 500;
    return c.json({ error: message }, status);
  }
}

export async function handlePhoto(c: Context) {
  const id = c.req.param("id") ?? "";
  const photoId = c.req.param("photoId") ?? "";
  const file = await readNotePhotoBytes(id, photoId);
  if (!file) return c.json({ error: "Photo not found" }, 404);
  const safeName = file.filename.replace(/[\r\n"]/g, "");
  return c.body(Uint8Array.from(file.bytes), 200, {
    "Content-Type": file.mimeType,
    "Content-Disposition": `inline; filename="${safeName}"`,
    "Cache-Control": "private, max-age=3600",
  });
}

export async function handlePhotoMeta(c: Context) {
  const id = c.req.param("id") ?? "";
  const photoId = c.req.param("photoId") ?? "";
  const meta = await getNotePhotoMeta(id, photoId, NOTE_UPLOAD_CHUNK_BYTES);
  if (!meta) return c.json({ error: "Photo not found" }, 404);
  return c.json({ photo: { ...meta, chunkSize: NOTE_UPLOAD_CHUNK_BYTES } });
}

export async function handlePhotoChunk(c: Context) {
  const id = c.req.param("id") ?? "";
  const photoId = c.req.param("photoId") ?? "";
  const index = Number(c.req.param("index"));
  try {
    const chunk = await getNotePhotoChunk(id, photoId, index, NOTE_UPLOAD_CHUNK_BYTES);
    if (!chunk) return c.json({ error: "Photo not found" }, 404);
    return c.json({ chunk });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, /invalid/i.test(message) ? 400 : 500);
  }
}

export async function handleAudioChunk(c: Context) {
  const id = c.req.param("id") ?? "";
  const index = Number(c.req.param("index"));
  try {
    const chunk = await getNoteAudioChunk(id, index, NOTE_UPLOAD_CHUNK_BYTES);
    if (!chunk) return c.json({ error: "Audio not found" }, 404);
    return c.json({ chunk });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, /invalid/i.test(message) ? 400 : 500);
  }
}

export async function handleCreateVideoUpload(c: Context) {
  try {
    const id = c.req.param("id") ?? "";
    const body = (await c.req.json()) as {
      filename?: string;
      mimeType?: string;
      byteLength?: number;
      offsetSeconds?: number;
      durationSeconds?: number;
      audioFileOffsetSeconds?: number;
      capturedAt?: string;
    };
    const upload = await createNoteVideoUpload({
      noteId: id,
      filename: body.filename || `note-video-${Date.now()}.mp4`,
      mimeType: body.mimeType,
      byteLength: Number(body.byteLength),
      offsetSeconds: Number(body.offsetSeconds) || 0,
      durationSeconds: Number(body.durationSeconds) || 0,
      audioFileOffsetSeconds: typeof body.audioFileOffsetSeconds === "number" ? body.audioFileOffsetSeconds : undefined,
      capturedAt: typeof body.capturedAt === "string" ? body.capturedAt : undefined,
    });
    return c.json({ upload });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = /required|larger than/i.test(message) ? 400 : 500;
    return c.json({ error: message }, status);
  }
}

export async function handleGetVideoUpload(c: Context) {
  const uploadId = c.req.param("uploadId") ?? "";
  const upload = await getNoteVideoUpload(uploadId);
  if (!upload) return c.json({ error: "Upload not found" }, 404);
  return c.json({ upload });
}

export async function handlePutVideoUploadChunk(c: Context) {
  try {
    const uploadId = c.req.param("uploadId") ?? "";
    const index = Number(c.req.param("index"));
    const body = (await c.req.json()) as { data?: string };
    if (!body.data || typeof body.data !== "string") {
      return c.json({ error: "data is required" }, 400);
    }
    const upload = await putNoteVideoChunk({ id: uploadId, index, data: body.data });
    return c.json({ upload });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = /not found/i.test(message) ? 404 : /invalid|empty|expected/i.test(message) ? 400 : 500;
    return c.json({ error: message }, status);
  }
}

export async function handleCompleteVideoUpload(c: Context) {
  try {
    const uploadId = c.req.param("uploadId") ?? "";
    const finished = await completeNoteVideoUpload(uploadId);
    return c.json({ upload: finished.upload, video: finished.video });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = /not found/i.test(message) ? 404 : /incomplete/i.test(message) ? 409 : 500;
    return c.json({ error: message }, status);
  }
}

export async function handleAttachVideo(c: Context) {
  try {
    const id = c.req.param("id") ?? "";
    const body = (await c.req.json()) as {
      video?: string;
      filename?: string;
      mimeType?: string;
      offsetSeconds?: number;
      durationSeconds?: number;
      audioFileOffsetSeconds?: number;
      capturedAt?: string;
    };
    if (!body.video || typeof body.video !== "string") {
      return c.json({ error: "video is required" }, 400);
    }
    const bytes = Buffer.from(body.video, "base64");
    if (!bytes.length) return c.json({ error: "video is required" }, 400);
    const video = await attachNoteVideo({
      noteId: id,
      bytes,
      filename: body.filename || `note-video-${Date.now()}.mp4`,
      mimeType: body.mimeType,
      offsetSeconds: Number(body.offsetSeconds) || 0,
      durationSeconds: Number(body.durationSeconds) || 0,
      audioFileOffsetSeconds: typeof body.audioFileOffsetSeconds === "number" ? body.audioFileOffsetSeconds : undefined,
      capturedAt: typeof body.capturedAt === "string" ? body.capturedAt : undefined,
    });
    return c.json({ video });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = /not found/i.test(message) ? 404 : /required|larger than/i.test(message) ? 400 : 500;
    return c.json({ error: message }, status);
  }
}

export async function handleVideo(c: Context) {
  const id = c.req.param("id") ?? "";
  const videoId = c.req.param("videoId") ?? "";
  const file = await readNoteVideoBytes(id, videoId);
  if (!file) return c.json({ error: "Video not found" }, 404);
  const safeName = file.filename.replace(/[\r\n"]/g, "");
  return c.body(Uint8Array.from(file.bytes), 200, {
    "Content-Type": file.mimeType,
    "Content-Disposition": `inline; filename="${safeName}"`,
    "Cache-Control": "private, max-age=3600",
  });
}

export async function handleVideoMeta(c: Context) {
  const id = c.req.param("id") ?? "";
  const videoId = c.req.param("videoId") ?? "";
  const meta = await getNoteVideoMeta(id, videoId, NOTE_UPLOAD_CHUNK_BYTES);
  if (!meta) return c.json({ error: "Video not found" }, 404);
  return c.json({ video: { ...meta, chunkSize: NOTE_UPLOAD_CHUNK_BYTES } });
}

export async function handleVideoChunk(c: Context) {
  const id = c.req.param("id") ?? "";
  const videoId = c.req.param("videoId") ?? "";
  const index = Number(c.req.param("index"));
  try {
    const chunk = await getNoteVideoChunk(id, videoId, index, NOTE_UPLOAD_CHUNK_BYTES);
    if (!chunk) return c.json({ error: "Video not found" }, 404);
    return c.json({ chunk });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, /invalid/i.test(message) ? 400 : 500);
  }
}

export async function handleAsideSignoff(c: Context) {
  try {
    const body = (await c.req.json()) as { text?: string; recent?: string[]; scene?: string };
    const end = await classifyAsideSignoff({
      text: typeof body.text === "string" ? body.text : "",
      recent: Array.isArray(body.recent) ? body.recent.filter((line) => typeof line === "string") : [],
      scene: body.scene === "talk" ? "talk" : "meeting",
    });
    return c.json({ end });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message, end: false }, 500);
  }
}

export async function handleAttachAsides(c: Context) {
  try {
    const id = c.req.param("id") ?? "";
    const body = (await c.req.json()) as { asides?: AudioNoteAside[] };
    if (!Array.isArray(body.asides)) return c.json({ error: "asides are required" }, 400);
    const asides = await attachNoteAsides({ noteId: id, asides: body.asides });
    return c.json({ asides });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, /not found/i.test(message) ? 404 : 400);
  }
}

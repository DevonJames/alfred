import { createHash } from "node:crypto";
import { mkdir, open, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { activeProfileId, oipRootForProfile } from "../oip-memory.js";

export const NOTE_BRIEF_CHUNK_BYTES = 256 * 1024;
const DEFAULT_VOICE_ID = "qXcNpxDCD6dKvASibF0r";

function briefsRoot(profileId?: string): string {
  return path.join(oipRootForProfile(activeProfileId(profileId)), "indexes", "note-briefs");
}

export function speechHash(speech: string): string {
  return createHash("sha1").update(speech).digest("hex").slice(0, 16);
}

export function briefAudioPath(noteId: string, hash: string, profileId?: string): string {
  return path.join(briefsRoot(profileId), `${noteId}-${hash}.mp3`);
}

function elevenKey(): string | undefined {
  return process.env.ELEVENLABS_API_KEY?.trim() || process.env.ELEVEN_API_KEY?.trim() || undefined;
}

function voiceId(override?: string): string {
  return override?.trim() || process.env.ELEVENLABS_VOICE_ID?.trim() || DEFAULT_VOICE_ID;
}

export async function synthesizeNoteBriefMp3(speech: string, voice?: string): Promise<Buffer> {
  const apiKey = elevenKey();
  if (!apiKey) {
    throw new Error("Brief Me needs ELEVENLABS_API_KEY on your Mac.");
  }
  const text = speech.trim();
  if (!text) throw new Error("There's nothing to brief on that note yet.");

  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId(voice))}`, {
    method: "POST",
    headers: {
      "xi-api-key": apiKey,
      accept: "audio/mpeg",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      text,
      model_id: process.env.ALFRED_NOTES_TTS_MODEL?.trim() || "eleven_flash_v2_5",
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) {
    const payload = (await res.json().catch(() => ({}))) as { detail?: { message?: string } };
    throw new Error(payload.detail?.message || `Couldn't speak that note (${res.status}).`);
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  if (!bytes.length) throw new Error("TTS returned an empty audio file.");
  return bytes;
}

export async function writeNoteBriefAudio(
  noteId: string,
  speech: string,
  bytes: Buffer,
  profileId?: string,
): Promise<{ path: string; hash: string; byteLength: number }> {
  const hash = speechHash(speech);
  const dest = briefAudioPath(noteId, hash, profileId);
  await mkdir(path.dirname(dest), { recursive: true });
  await writeFile(dest, bytes);
  return { path: dest, hash, byteLength: bytes.length };
}

export async function readNoteBriefAudio(
  noteId: string,
  hash: string,
  profileId?: string,
): Promise<{ bytes: Buffer; mimeType: string; filename: string; byteLength: number } | null> {
  const dest = briefAudioPath(noteId, hash, profileId);
  try {
    const info = await stat(dest);
    if (!info.isFile() || info.size === 0) return null;
    return {
      bytes: await readFile(dest),
      mimeType: "audio/mpeg",
      filename: `note-brief-${noteId}.mp3`,
      byteLength: info.size,
    };
  } catch {
    return null;
  }
}

export async function getNoteBriefAudioMeta(
  noteId: string,
  hash: string,
  chunkSize = NOTE_BRIEF_CHUNK_BYTES,
  profileId?: string,
): Promise<{ filename: string; mimeType: string; byteLength: number; totalChunks: number; hash: string } | null> {
  const dest = briefAudioPath(noteId, hash, profileId);
  try {
    const info = await stat(dest);
    if (!info.isFile() || info.size === 0) return null;
    return {
      filename: `note-brief-${noteId}.mp3`,
      mimeType: "audio/mpeg",
      byteLength: info.size,
      totalChunks: Math.max(1, Math.ceil(info.size / chunkSize)),
      hash,
    };
  } catch {
    return null;
  }
}

export async function getNoteBriefAudioChunk(
  noteId: string,
  hash: string,
  index: number,
  chunkSize = NOTE_BRIEF_CHUNK_BYTES,
  profileId?: string,
): Promise<{ index: number; data: string; totalChunks: number; byteLength: number } | null> {
  const dest = briefAudioPath(noteId, hash, profileId);
  let info: { size: number };
  try {
    info = await stat(dest);
  } catch {
    return null;
  }
  const totalChunks = Math.max(1, Math.ceil(info.size / chunkSize));
  if (!Number.isInteger(index) || index < 0 || index >= totalChunks) {
    throw new Error("Invalid chunk index");
  }
  const start = index * chunkSize;
  const length = Math.min(chunkSize, info.size - start);
  const handle = await open(dest, "r");
  try {
    const bytes = Buffer.alloc(length);
    const read = await handle.read(bytes, 0, length, start);
    return {
      index,
      data: bytes.subarray(0, read.bytesRead).toString("base64"),
      totalChunks,
      byteLength: info.size,
    };
  } finally {
    await handle.close();
  }
}

import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** 5-minute segments — same as alfred-home, and each 16 kHz mono WAV stays under OpenAI's 25 MB cap. */
export const AUDIO_STT_CHUNK_SECONDS = 5 * 60;
const OPENAI_SAFE_BYTES = 20 * 1024 * 1024;
const WHOLE_FILE_MAX_SECONDS = 8 * 60;

export interface AudioSttChunk {
  index: number;
  bytes: Buffer;
  filename: string;
  mimeType: string;
  startSeconds: number;
}

export interface SplitAudioResult {
  chunks: AudioSttChunk[];
  durationSeconds: number | null;
  usedFfmpeg: boolean;
}

const FFMPEG_CANDIDATES = [
  process.env.FFMPEG_PATH,
  "ffmpeg",
  "/opt/homebrew/bin/ffmpeg",
  "/usr/local/bin/ffmpeg",
  "/usr/bin/ffmpeg",
].filter((p): p is string => Boolean(p?.trim()));

const FFPROBE_CANDIDATES = [
  process.env.FFPROBE_PATH,
  "ffprobe",
  "/opt/homebrew/bin/ffprobe",
  "/usr/local/bin/ffprobe",
  "/usr/bin/ffprobe",
].filter((p): p is string => Boolean(p?.trim()));

let resolvedFfmpeg: string | null | undefined;
let resolvedFfprobe: string | null | undefined;

async function firstExecutable(candidates: string[]): Promise<string | null> {
  for (const candidate of candidates) {
    if (candidate === "ffmpeg" || candidate === "ffprobe") {
      try {
        await execFileAsync(candidate, ["-version"], { timeout: 5000 });
        return candidate;
      } catch {
        continue;
      }
    }
    try {
      await access(candidate);
      return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

export async function resolveFfmpeg(): Promise<string | null> {
  if (resolvedFfmpeg !== undefined) return resolvedFfmpeg;
  resolvedFfmpeg = await firstExecutable(FFMPEG_CANDIDATES);
  return resolvedFfmpeg;
}

export async function resolveFfprobe(): Promise<string | null> {
  if (resolvedFfprobe !== undefined) return resolvedFfprobe;
  resolvedFfprobe = await firstExecutable(FFPROBE_CANDIDATES);
  return resolvedFfprobe;
}

export function shouldChunkAudio(opts: {
  byteLength: number;
  durationSeconds?: number | null;
  force?: boolean;
}): boolean {
  if (opts.force) return true;
  if (opts.byteLength > OPENAI_SAFE_BYTES) return true;
  if (opts.durationSeconds != null && opts.durationSeconds > WHOLE_FILE_MAX_SECONDS) return true;
  return false;
}

export function joinChunkTranscripts(parts: string[]): string {
  return parts.map((part) => part.trim()).filter(Boolean).join("\n\n");
}

function inputExtension(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  if ([".m4a", ".mp4", ".mp3", ".wav", ".webm", ".ogg", ".flac", ".aac", ".caf"].includes(ext)) {
    return ext;
  }
  return ".m4a";
}

export async function probeAudioDurationSeconds(
  bytes: Buffer,
  filename: string,
): Promise<number | null> {
  const ffprobe = await resolveFfprobe();
  if (!ffprobe) return null;
  const dir = await mkdtemp(path.join(tmpdir(), "alfred-probe-"));
  const inputPath = path.join(dir, `input${inputExtension(filename)}`);
  try {
    await writeFile(inputPath, bytes);
    const { stdout } = await execFileAsync(
      ffprobe,
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", inputPath],
      { timeout: 30_000 },
    );
    const value = Number.parseFloat(stdout.trim());
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function splitAudioForStt(opts: {
  bytes: Buffer;
  filename: string;
  segmentSeconds?: number;
  force?: boolean;
}): Promise<SplitAudioResult> {
  const durationSeconds = await probeAudioDurationSeconds(opts.bytes, opts.filename);
  const segmentSeconds = opts.segmentSeconds ?? AUDIO_STT_CHUNK_SECONDS;
  if (
    !shouldChunkAudio({
      byteLength: opts.bytes.length,
      durationSeconds,
      force: opts.force,
    })
  ) {
    return {
      chunks: [
        {
          index: 0,
          bytes: opts.bytes,
          filename: opts.filename,
          mimeType: "application/octet-stream",
          startSeconds: 0,
        },
      ],
      durationSeconds,
      usedFfmpeg: false,
    };
  }

  const ffmpeg = await resolveFfmpeg();
  if (!ffmpeg) {
    console.warn("[notes] ffmpeg not found; transcribing the whole file");
    return {
      chunks: [
        {
          index: 0,
          bytes: opts.bytes,
          filename: opts.filename,
          mimeType: "application/octet-stream",
          startSeconds: 0,
        },
      ],
      durationSeconds,
      usedFfmpeg: false,
    };
  }

  const dir = await mkdtemp(path.join(tmpdir(), "alfred-stt-"));
  const inputPath = path.join(dir, `input${inputExtension(opts.filename)}`);
  const outputPattern = path.join(dir, "segment_%03d.wav");
  try {
    await writeFile(inputPath, opts.bytes);
    await execFileAsync(
      ffmpeg,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        inputPath,
        "-ac",
        "1",
        "-ar",
        "16000",
        "-f",
        "segment",
        "-segment_time",
        String(segmentSeconds),
        "-c",
        "pcm_s16le",
        outputPattern,
      ],
      { timeout: 30 * 60 * 1000 },
    );
    const names = (await readdir(dir))
      .filter((name) => name.startsWith("segment_") && name.endsWith(".wav"))
      .sort();
    if (names.length === 0) {
      throw new Error("ffmpeg produced no audio chunks");
    }
    const chunks: AudioSttChunk[] = [];
    for (const [index, name] of names.entries()) {
      chunks.push({
        index,
        bytes: await readFile(path.join(dir, name)),
        filename: name,
        mimeType: "audio/wav",
        startSeconds: index * segmentSeconds,
      });
    }
    return { chunks, durationSeconds, usedFfmpeg: true };
  } catch (err) {
    console.warn("[notes] ffmpeg chunking failed; using the whole file:", err);
    return {
      chunks: [
        {
          index: 0,
          bytes: opts.bytes,
          filename: opts.filename,
          mimeType: "application/octet-stream",
          startSeconds: 0,
        },
      ],
      durationSeconds,
      usedFfmpeg: false,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export interface NoteVideoAudioClip {
  bytes: Buffer;
  filename: string;
  offsetSeconds: number;
  durationSeconds: number;
  audioFileOffsetSeconds?: number;
}

export function unstitchedAudioOffset(
  clip: Pick<NoteVideoAudioClip, "offsetSeconds" | "durationSeconds" | "audioFileOffsetSeconds">,
  all: Array<Pick<NoteVideoAudioClip, "offsetSeconds" | "durationSeconds" | "audioFileOffsetSeconds">>,
): number {
  if (typeof clip.audioFileOffsetSeconds === "number" && Number.isFinite(clip.audioFileOffsetSeconds)) {
    return Math.max(0, clip.audioFileOffsetSeconds);
  }
  const prior = all
    .filter((item) => item !== clip && item.offsetSeconds < clip.offsetSeconds)
    .reduce((sum, item) => sum + Math.max(0, item.durationSeconds || 0), 0);
  return Math.max(0, clip.offsetSeconds - prior);
}

export function stitchInsertPlan(
  clips: Array<Pick<NoteVideoAudioClip, "offsetSeconds" | "durationSeconds" | "audioFileOffsetSeconds">>,
): Array<{ index: number; insertAt: number; durationSeconds: number }> {
  const indexed = clips.map((clip, index) => ({ clip, index }));
  indexed.sort((a, b) => unstitchedAudioOffset(a.clip, clips) - unstitchedAudioOffset(b.clip, clips));
  let shift = 0;
  return indexed.map(({ clip, index }) => {
    const insertAt = unstitchedAudioOffset(clip, clips) + shift;
    const durationSeconds = Math.max(0, clip.durationSeconds || 0);
    shift += durationSeconds;
    return { index, insertAt, durationSeconds };
  });
}

async function writeTempMedia(dir: string, filename: string, bytes: Buffer): Promise<string> {
  const ext = path.extname(filename).toLowerCase() || ".bin";
  const safe = `media-${Math.random().toString(16).slice(2)}${ext}`;
  const dest = path.join(dir, safe);
  await writeFile(dest, bytes);
  return dest;
}

export async function extractMediaAudioWav(bytes: Buffer, filename: string): Promise<Buffer | null> {
  const ffmpeg = await resolveFfmpeg();
  if (!ffmpeg) return null;
  const dir = await mkdtemp(path.join(tmpdir(), "alfred-vid-audio-"));
  try {
    const inputPath = await writeTempMedia(dir, filename, bytes);
    const outputPath = path.join(dir, "audio.wav");
    await execFileAsync(
      ffmpeg,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        inputPath,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        outputPath,
      ],
      { timeout: 5 * 60 * 1000 },
    );
    const wav = await readFile(outputPath);
    return wav.length > 44 ? wav : null;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function extractVideoFirstFrame(
  bytes: Buffer,
  filename: string,
): Promise<{ bytes: Buffer; filename: string; mimeType: string } | null> {
  const ffmpeg = await resolveFfmpeg();
  if (!ffmpeg) return null;
  const dir = await mkdtemp(path.join(tmpdir(), "alfred-vid-frame-"));
  try {
    const inputPath = await writeTempMedia(dir, filename, bytes);
    const outputPath = path.join(dir, "frame.jpg");
    await execFileAsync(
      ffmpeg,
      ["-hide_banner", "-loglevel", "error", "-y", "-i", inputPath, "-frames:v", "1", "-q:v", "3", outputPath],
      { timeout: 60_000 },
    );
    const frame = await readFile(outputPath);
    return frame.length > 32 ? { bytes: frame, filename: "video-frame.jpg", mimeType: "image/jpeg" } : null;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function makeSilenceWav(ffmpeg: string, seconds: number, dest: string): Promise<void> {
  const duration = Math.max(0.05, seconds);
  await execFileAsync(
    ffmpeg,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      `anullsrc=r=16000:cl=mono`,
      "-t",
      duration.toFixed(3),
      "-c:a",
      "pcm_s16le",
      dest,
    ],
    { timeout: 30_000 },
  );
}

async function toMonoWav(ffmpeg: string, inputPath: string, dest: string): Promise<void> {
  await execFileAsync(
    ffmpeg,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      inputPath,
      "-ac",
      "1",
      "-ar",
      "16000",
      "-c:a",
      "pcm_s16le",
      dest,
    ],
    { timeout: 10 * 60 * 1000 },
  );
}

async function spliceWavAt(
  ffmpeg: string,
  basePath: string,
  insertPath: string,
  offsetSeconds: number,
  dest: string,
): Promise<void> {
  const dir = path.dirname(dest);
  const part1 = path.join(dir, `part1-${path.basename(dest)}`);
  const part2 = path.join(dir, `part2-${path.basename(dest)}`);
  const listPath = path.join(dir, `concat-${path.basename(dest)}.txt`);
  const duration = (await probeAudioDurationSeconds(await readFile(basePath), path.basename(basePath))) ?? 0;
  const offset = Math.max(0, offsetSeconds);
  const pieces: string[] = [];

  if (offset > 0.02 && duration > 0.02) {
    await execFileAsync(
      ffmpeg,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        basePath,
        "-t",
        Math.min(offset, duration).toFixed(3),
        "-c:a",
        "pcm_s16le",
        part1,
      ],
      { timeout: 10 * 60 * 1000 },
    );
    pieces.push(part1);
  }
  pieces.push(insertPath);
  if (offset < duration - 0.02) {
    await execFileAsync(
      ffmpeg,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-ss",
        offset.toFixed(3),
        "-i",
        basePath,
        "-c:a",
        "pcm_s16le",
        part2,
      ],
      { timeout: 10 * 60 * 1000 },
    );
    pieces.push(part2);
  }
  await writeFile(
    listPath,
    pieces.map((item) => `file '${item.replace(/'/g, "'\\''")}'`).join("\n"),
  );
  await execFileAsync(
    ffmpeg,
    ["-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", listPath, "-c", "copy", dest],
    { timeout: 10 * 60 * 1000 },
  );
}

export async function stitchVideoAudioClips(opts: {
  noteBytes: Buffer;
  noteFilename: string;
  clips: NoteVideoAudioClip[];
}): Promise<{ bytes: Buffer; filename: string; mimeType: string; durationSeconds: number | null } | null> {
  if (!opts.clips.length) return null;
  const ffmpeg = await resolveFfmpeg();
  if (!ffmpeg) {
    console.warn("[notes] ffmpeg not found; leaving video audio unstitched");
    return null;
  }

  const dir = await mkdtemp(path.join(tmpdir(), "alfred-vid-stitch-"));
  try {
    const noteInput = await writeTempMedia(dir, opts.noteFilename, opts.noteBytes);
    let current = path.join(dir, "note.wav");
    await toMonoWav(ffmpeg, noteInput, current);

    const plan = stitchInsertPlan(opts.clips);
    let shift = 0;
    for (const step of plan) {
      const clip = opts.clips[step.index];
      if (!clip) continue;
      const extracted = await extractMediaAudioWav(clip.bytes, clip.filename);
      const insertPath = path.join(dir, `insert-${step.index}.wav`);
      if (extracted) {
        await writeFile(insertPath, extracted);
      } else {
        const seconds = step.durationSeconds || (await probeAudioDurationSeconds(clip.bytes, clip.filename)) || 0.5;
        await makeSilenceWav(ffmpeg, seconds, insertPath);
      }
      const actualDuration =
        (await probeAudioDurationSeconds(await readFile(insertPath), "insert.wav")) ?? step.durationSeconds;
      const insertAt = unstitchedAudioOffset(clip, opts.clips) + shift;
      const next = path.join(dir, `stitched-${step.index}.wav`);
      await spliceWavAt(ffmpeg, current, insertPath, insertAt, next);
      current = next;
      shift += Math.max(0, actualDuration);
    }

    const bytes = await readFile(current);
    const durationSeconds = await probeAudioDurationSeconds(bytes, "recording-stitched.wav");
    return {
      bytes,
      filename: "recording-stitched.wav",
      mimeType: "audio/wav",
      durationSeconds,
    };
  } catch (err) {
    console.warn("[notes] video audio stitch failed:", err);
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

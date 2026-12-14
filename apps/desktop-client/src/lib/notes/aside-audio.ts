/**
 * Turn a live-note aside transcript into speech that can be spliced into the
 * meeting recording the same way video audio is.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { probeAudioDurationSeconds, resolveFfmpeg } from "./audio-chunks.js";

const execFileAsync = promisify(execFile);

export function formatAsideForSpeech(transcript: string): string {
  return transcript
    .replace(/^You:\s*/gm, "You said: ")
    .replace(/^Alfred:\s*/gm, "Alfred said: ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 12_000);
}

export function formatAsideTranscriptBlock(
  asides: Array<{ offsetSeconds: number; transcript: string }>,
): string {
  if (!asides.length) return "";
  return asides
    .map((aside) => {
      const total = Math.max(0, Math.round(aside.offsetSeconds));
      const label = `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
      return `Aside with Alfred at ${label} (verbatim; prefer this wording):\n${aside.transcript.trim()}`;
    })
    .join("\n\n");
}

export async function renderAsideWav(transcript: string): Promise<Buffer | null> {
  const speech = formatAsideForSpeech(transcript);
  if (!speech) return null;
  const ffmpeg = await resolveFfmpeg();
  if (!ffmpeg) return null;
  const dir = await mkdtemp(path.join(tmpdir(), "alfred-aside-"));
  try {
    const textPath = path.join(dir, "aside.txt");
    const aiffPath = path.join(dir, "aside.aiff");
    const wavPath = path.join(dir, "aside.wav");
    await writeFile(textPath, speech, "utf8");
    await execFileAsync("say", ["-f", textPath, "-o", aiffPath], { timeout: 120_000 });
    await execFileAsync(
      ffmpeg,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        aiffPath,
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        wavPath,
      ],
      { timeout: 60_000 },
    );
    const wav = await readFile(wavPath);
    return wav.length > 44 ? wav : null;
  } catch (err) {
    console.warn("[notes] aside speech render failed:", err);
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function asideWavDurationSeconds(bytes: Buffer): Promise<number> {
  return (await probeAudioDurationSeconds(bytes, "aside.wav")) ?? 0;
}

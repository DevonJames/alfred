import { readFile } from "node:fs/promises";
import path from "node:path";
import { resolveRepoRoot } from "@alfred/memory";

const TTL_MS = 10 * 60 * 1000;

export type VoicePrelude = {
  assistant: string;
  focus?: Record<string, unknown>;
  at: string;
};

type PreludeFile = { rooms: Record<string, VoicePrelude> };

function preludePath(): string {
  return path.join(resolveRepoRoot(), "data", "desktop-client", "voice-prelude.json");
}

/** The opening line FitnessAlly already played, keyed by the GPT Live room. */
export async function readVoicePrelude(room: string): Promise<VoicePrelude | null> {
  let parsed: Partial<PreludeFile>;
  try {
    parsed = JSON.parse(await readFile(preludePath(), "utf8")) as Partial<PreludeFile>;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    throw err;
  }
  const item = parsed.rooms?.[room];
  if (!item?.assistant) return null;
  if (Date.now() - Date.parse(item.at) > TTL_MS) return null;
  return item;
}

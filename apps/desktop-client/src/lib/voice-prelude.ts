import { mkdir, readFile, writeFile } from "node:fs/promises";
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

export async function saveVoicePrelude(
  room: string,
  prelude: { assistant: string; focus?: Record<string, unknown> },
): Promise<void> {
  const file = await readFileSafe();
  const now = Date.now();
  for (const [name, item] of Object.entries(file.rooms)) {
    if (now - Date.parse(item.at) > TTL_MS) delete file.rooms[name];
  }
  file.rooms[room] = {
    assistant: prelude.assistant,
    ...(prelude.focus ? { focus: prelude.focus } : {}),
    at: new Date(now).toISOString(),
  };
  const filePath = preludePath();
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(file, null, 2)}\n`, "utf8");
}

export async function readVoicePrelude(room: string): Promise<VoicePrelude | null> {
  const item = (await readFileSafe()).rooms[room];
  if (!item?.assistant) return null;
  if (Date.now() - Date.parse(item.at) > TTL_MS) return null;
  return item;
}

async function readFileSafe(): Promise<PreludeFile> {
  try {
    const parsed = JSON.parse(await readFile(preludePath(), "utf8")) as Partial<PreludeFile>;
    return { rooms: parsed.rooms && typeof parsed.rooms === "object" ? parsed.rooms : {} };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { rooms: {} };
    throw err;
  }
}

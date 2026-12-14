/**
 * Which voice stack and which saved voice Talk uses.
 * The file is the source of truth. `make alfred` does not pick the model.
 */
import { isLocalOnly } from "@alfred/core";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { alfredDataRoot, desktopDataFile } from "./data-root.js";

export type VoiceStack = "cascade" | "live" | "live2";

export type SavedVoice = {
  id: string;
  name: string;
  prompt?: string;
};

export type VoiceChoice = {
  stack: VoiceStack;
  elevenLabsVoices: SavedVoice[];
  selectedElevenLabsVoiceId: string;
  gptLiveVoices: SavedVoice[];
  selectedGptLiveVoiceId: string;
};

export const ALFRED_ELEVENLABS_VOICE_ID = "qXcNpxDCD6dKvASibF0r";

const ALFRED_ELEVEN: SavedVoice = { id: ALFRED_ELEVENLABS_VOICE_ID, name: "Alfred" };

function choicePath(): string {
  return desktopDataFile("voice-choice.json");
}

function gptCachePath(): string {
  const fromEnv = process.env.ALFRED_GPT_LIVE_VOICE_CACHE?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  return path.join(alfredDataRoot(), "gpt-live", "voice.json");
}

function readGptCache(): SavedVoice | null {
  try {
    const parsed = JSON.parse(readFileSync(gptCachePath(), "utf8")) as {
      id?: string;
      name?: string;
      prompt?: string;
    };
    if (!parsed.id?.startsWith("voice_")) return null;
    return {
      id: parsed.id,
      name: parsed.name?.trim() || "Alfred",
      prompt: parsed.prompt?.trim() || undefined,
    };
  } catch {
    return null;
  }
}

export function defaultVoiceChoice(): VoiceChoice {
  const envEleven = process.env.ELEVENLABS_VOICE_ID?.trim();
  const elevenLabsVoices = [{ ...ALFRED_ELEVEN }];
  if (envEleven && envEleven !== ALFRED_ELEVEN.id) {
    elevenLabsVoices.push({ id: envEleven, name: "Custom" });
  }
  const cached = readGptCache();
  const gptLiveVoices = cached ? [cached] : [];
  return {
    stack: "cascade",
    elevenLabsVoices,
    selectedElevenLabsVoiceId: envEleven || ALFRED_ELEVEN.id,
    gptLiveVoices,
    selectedGptLiveVoiceId: cached?.id ?? "",
  };
}

function normalize(raw: Partial<VoiceChoice> | null): VoiceChoice {
  const base = defaultVoiceChoice();
  const stack: VoiceStack =
    raw?.stack === "live" || raw?.stack === "live2" || raw?.stack === "cascade" ? raw.stack : base.stack;
  const elevenLabsVoices = mergeVoices(base.elevenLabsVoices, raw?.elevenLabsVoices);
  const gptLiveVoices = mergeVoices(base.gptLiveVoices, raw?.gptLiveVoices);
  const selectedEleven =
    elevenLabsVoices.some((voice) => voice.id === raw?.selectedElevenLabsVoiceId)
      ? raw!.selectedElevenLabsVoiceId!
      : elevenLabsVoices[0]!.id;
  const selectedGpt =
    gptLiveVoices.some((voice) => voice.id === raw?.selectedGptLiveVoiceId)
      ? raw!.selectedGptLiveVoiceId!
      : (gptLiveVoices[0]?.id ?? "");
  return {
    stack,
    elevenLabsVoices,
    selectedElevenLabsVoiceId: selectedEleven,
    gptLiveVoices,
    selectedGptLiveVoiceId: selectedGpt,
  };
}

function mergeVoices(seed: SavedVoice[], extra: SavedVoice[] | undefined): SavedVoice[] {
  const out: SavedVoice[] = [];
  const seen = new Set<string>();
  for (const voice of [...seed, ...(extra ?? [])]) {
    const id = voice?.id?.trim();
    const name = voice?.name?.trim();
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name, ...(voice.prompt?.trim() ? { prompt: voice.prompt.trim() } : {}) });
  }
  return out;
}

let current = normalize(null);

export function currentVoiceChoice(): VoiceChoice {
  return current;
}

export function currentVoiceStack(): VoiceStack {
  // GPT-Live and the Speech Engine are cloud models. The saved choice stays;
  // Talk uses the cascade worker until local-only is turned off.
  if (isLocalOnly()) return "cascade";
  return current.stack;
}

export function selectedElevenLabsVoiceId(): string {
  return current.selectedElevenLabsVoiceId || ALFRED_ELEVENLABS_VOICE_ID;
}

export function selectedGptLiveVoice(): SavedVoice | null {
  return current.gptLiveVoices.find((voice) => voice.id === current.selectedGptLiveVoiceId) ?? null;
}

export async function loadVoiceChoice(): Promise<VoiceChoice> {
  try {
    current = normalize(JSON.parse(await readFile(choicePath(), "utf8")) as Partial<VoiceChoice>);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") throw err;
    current = defaultVoiceChoice();
    if (!existsSync(choicePath())) await saveVoiceChoice(current);
  }
  return current;
}

export async function saveVoiceChoice(next: VoiceChoice): Promise<VoiceChoice> {
  current = normalize(next);
  const file = choicePath();
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(current, null, 2)}\n`, "utf8");
  return current;
}

export async function addElevenLabsVoice(id: string, name: string): Promise<VoiceChoice> {
  const choice = await loadVoiceChoice();
  choice.elevenLabsVoices = mergeVoices(choice.elevenLabsVoices, [{ id, name }]);
  choice.selectedElevenLabsVoiceId = id.trim();
  return saveVoiceChoice(choice);
}

export async function addGptLiveVoice(voice: SavedVoice): Promise<VoiceChoice> {
  const choice = await loadVoiceChoice();
  choice.gptLiveVoices = mergeVoices(choice.gptLiveVoices, [voice]);
  choice.selectedGptLiveVoiceId = voice.id;
  return saveVoiceChoice(choice);
}

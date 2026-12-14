/**
 * Read the Voice settings file written by the desktop client.
 * Both processes use `data/desktop-client/voice-choice.json`.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

export type SavedVoice = { id: string; name: string; prompt?: string };

type VoiceChoiceFile = {
  selectedElevenLabsVoiceId?: string;
  selectedGptLiveVoiceId?: string;
  gptLiveVoices?: SavedVoice[];
};

function choicePath(): string {
  const root = process.env.ALFRED_DATA_ROOT?.trim() || path.resolve(process.cwd(), "../../data");
  return path.join(root, "desktop-client", "voice-choice.json");
}

function readChoice(): VoiceChoiceFile | null {
  try {
    return JSON.parse(readFileSync(choicePath(), "utf8")) as VoiceChoiceFile;
  } catch {
    return null;
  }
}

export function readSelectedElevenLabsVoiceId(): string | undefined {
  const id = readChoice()?.selectedElevenLabsVoiceId?.trim();
  return id || undefined;
}

export function readSelectedGptLiveVoice(): SavedVoice | null {
  const choice = readChoice();
  const id = choice?.selectedGptLiveVoiceId?.trim();
  if (!id) return null;
  const voice = choice?.gptLiveVoices?.find((item) => item.id === id);
  if (!voice?.id) return { id, name: "Alfred" };
  return voice;
}

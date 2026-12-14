/**
 * NVC practice state for VOICE=live2 (Speech Engine).
 * Cascade / GPT-Live use alfred.control on the voice worker instead.
 */
import {
  buildNvcDebriefInstructions,
  buildNvcOpeningInstructions,
  buildNvcPracticeInstructions,
  normalizeNvcConfig,
  parseNvcRubricDisplay,
  type NvcPracticeConfig,
  type NvcPracticeState,
  type NvcRubricDisplay,
} from "@alfred/core";

let practice: NvcPracticeState | null = null;
let phase: "scene" | "debrief" = "scene";
let hud: { display: NvcRubricDisplay; until: number } | null = null;

export function getNvcSpeechState(): NvcPracticeState | null {
  return practice;
}

export function nvcSpeechExtraSystem(): string {
  if (!practice?.active) return "";
  if (phase === "debrief") {
    return [buildNvcPracticeInstructions(practice), buildNvcDebriefInstructions(practice)].join("\n\n");
  }
  return [buildNvcPracticeInstructions(practice), buildNvcOpeningInstructions(practice)].join("\n\n");
}

export function applyNvcSpeechCommand(command: {
  action: "start" | "end" | "configure" | "help";
  mode?: NvcPracticeConfig["mode"];
  heat?: NvcPracticeConfig["heat"];
  beginner?: boolean;
  topic?: string;
  topicSource?: NvcPracticeConfig["topicSource"];
}): { ok: true; practice: NvcPracticeState | null; kick?: string } {
  if (command.action === "help") {
    return { ok: true, practice };
  }
  if (command.action === "end") {
    if (practice?.mode === "live") {
      practice = null;
      phase = "scene";
      return { ok: true, practice: null };
    }
    if (!practice?.active) {
      return { ok: true, practice: null };
    }
    phase = "debrief";
    return {
      ok: true,
      practice,
      kick: "End NVC practice now. Give honest OFNR rubric feedback, then a short spoken debrief.",
    };
  }

  const config = normalizeNvcConfig({
    mode: command.mode ?? practice?.mode,
    heat: command.heat ?? practice?.heat,
    beginner: command.beginner ?? practice?.beginner,
    topic: command.topic ?? practice?.topic ?? "",
    topicSource: command.topicSource ?? practice?.topicSource,
  });

  if (command.action === "configure") {
    practice = {
      ...config,
      active: Boolean(practice?.active),
      startedAt: practice?.startedAt ?? new Date().toISOString(),
    };
    return { ok: true, practice };
  }

  practice = {
    ...config,
    active: true,
    startedAt: new Date().toISOString(),
  };
  phase = "scene";
  if (config.mode === "live") {
    return { ok: true, practice };
  }
  const kick =
    config.mode === "coach-demo"
      ? "Start NVC coach-demo practice now. I will be argumentative; you model NVC."
      : "Start NVC me-practice now. Open as the argumentative party at the chosen heat.";
  return { ok: true, practice, kick };
}

export function clearNvcSpeechPractice(): void {
  practice = null;
  phase = "scene";
}

export function publishNvcHud(display: NvcRubricDisplay): void {
  hud = { display, until: Date.now() + 30 * 60 * 1000 };
}

export function getNvcHud(): { display: NvcRubricDisplay; spokenAt: number } | null {
  if (!hud || Date.now() > hud.until) {
    hud = null;
    return null;
  }
  return { display: hud.display, spokenAt: Date.parse(hud.display.when) || Date.now() };
}

export function tryParseAndPublishNvcHud(raw: unknown): NvcRubricDisplay | null {
  const display = parseNvcRubricDisplay(raw);
  if (!display) return null;
  publishNvcHud(display);
  clearNvcSpeechPractice();
  return display;
}

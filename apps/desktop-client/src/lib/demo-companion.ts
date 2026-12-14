import { timingSafeEqual } from "node:crypto";
import { companionInstructions, companionProfile } from "@alfred/companion";

export type DemoCompanion = "mira" | "bash";

const SNAPSHOT_MAX = 4000;

let situationSnapshot = "";

export function demoCompanion(): DemoCompanion | null {
  const raw = process.env.ALFRED_DEMO_COMPANION?.trim().toLowerCase();
  if (raw === "mira" || raw === "bash") return raw;
  return null;
}

export function demoDisplayName(companion: DemoCompanion = demoCompanion() ?? "mira"): string {
  return companionProfile(companion).displayName;
}

export function demoEngineName(companion: DemoCompanion | null): string {
  if (!companion) return "Alfred live2";
  return companionProfile(companion).displayName;
}

export function demoAsrKeywords(companion: DemoCompanion | null): string[] {
  if (!companion) return ["Alfred"];
  return companionProfile(companion).asrKeywords;
}

export function demoSystemInstructions(companion: DemoCompanion): string {
  return companionInstructions(companion);
}

export function demoSecretMatches(provided: string | undefined, expected?: string): boolean {
  const want = (expected ?? process.env.ALFRED_DEMO_SECRET ?? "").trim();
  const got = provided ?? "";
  if (!want || !got) return false;
  const left = Buffer.from(want);
  const right = Buffer.from(got);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** Store the live ship snapshot. Empty text clears it. Longer text is cut at 4000 characters. */
export function setDemoSnapshot(snapshot: string): void {
  const trimmed = snapshot.trim();
  situationSnapshot = trimmed ? trimmed.slice(0, SNAPSHOT_MAX) : "";
}

export function demoSnapshot(): string {
  return situationSnapshot;
}

/** Prompt block for the next live2 reply. Absent when the slot is clear. */
export function currentShipExtraSystem(): string | undefined {
  if (!situationSnapshot) return undefined;
  return `CURRENT SHIP\n${situationSnapshot}`;
}

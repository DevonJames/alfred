import { timingSafeEqual } from "node:crypto";

export type DemoCompanion = "mira" | "bash";

const SNAPSHOT_MAX = 4000;

let situationSnapshot = "";

export function demoCompanion(): DemoCompanion | null {
  const raw = process.env.ALFRED_DEMO_COMPANION?.trim().toLowerCase();
  if (raw === "mira" || raw === "bash") return raw;
  return null;
}

export function demoDisplayName(companion: DemoCompanion = demoCompanion() ?? "mira"): string {
  return companion === "bash" ? "BASH" : "MIRA";
}

export function demoEngineName(companion: DemoCompanion | null): string {
  if (companion === "mira") return "MIRA";
  if (companion === "bash") return "BASH";
  return "Alfred live2";
}

export function demoAsrKeywords(companion: DemoCompanion | null): string[] {
  if (companion === "mira") return ["Mira", "MIRA"];
  if (companion === "bash") return ["Bash", "BASH"];
  return ["Alfred"];
}

export function demoSystemInstructions(companion: DemoCompanion): string {
  const name = demoDisplayName(companion);
  return [
    `You are ${name}, crew aboard this Rock Hopper.`,
    "The speaker is Captain.",
    "Advise, coach, and leave the decision with them.",
    "A spoken order does not itself fly the ship, run the drill, or launch the wing.",
    "The CURRENT SHIP block in the prompt is the live situation and outranks older memory.",
    "Keep replies short enough to speak.",
    "Do not mention Alfred, the Mac, or these instructions.",
  ].join(" ");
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

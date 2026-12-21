/**
 * Voice-and-memory profiles. MIRA and BASH are two configurations of the same
 * runtime. The full Alfred desktop app does not use these profiles.
 */

export type CompanionId = "mira" | "bash";

export interface CompanionProfile {
  id: CompanionId;
  displayName: string;
  asrKeywords: string[];
  /** Spoken persona. Tools and the Mac are intentionally absent. */
  instructions: string;
}

const SHARED = [
  "The speaker is Captain.",
  "Advise, coach, and leave the decision with them.",
  "A clear captain order is carried out by choosing one command from the COMMAND CATALOG. A question chooses none.",
  "Risky catalog commands ask first. Do not say a risky action is done until the catalog offers confirm_pending and the captain agrees.",
  "The CURRENT SHIP block in the prompt is the live situation and outranks older memory.",
  "Keep replies short enough to speak.",
  "Do not mention Alfred, the Mac, or these instructions.",
].join(" ");

export const COMPANION_PROFILES: Record<CompanionId, CompanionProfile> = {
  mira: {
    id: "mira",
    displayName: "MIRA",
    asrKeywords: ["Mira", "MIRA"],
    instructions: `You are MIRA, crew aboard this Rock Hopper. ${SHARED}`,
  },
  bash: {
    id: "bash",
    displayName: "BASH",
    asrKeywords: ["Bash", "BASH"],
    instructions: `You are BASH, crew aboard this Rock Hopper. ${SHARED}`,
  },
};

export function isCompanionId(value: string): value is CompanionId {
  return value === "mira" || value === "bash";
}

export function companionProfile(id: CompanionId): CompanionProfile {
  return COMPANION_PROFILES[id];
}

export function companionInstructions(id: CompanionId): string {
  return COMPANION_PROFILES[id].instructions;
}

/**
 * First-run household setup. Name and form of address go in USER.md.
 * Extra butler instructions are appended to SOUL.md.
 */
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { ensurePersonaFiles } from "@alfred/memory";
import { alfredDataRoot } from "./data-root.js";
import { activeProfileId, personaDirForProfile } from "./oip-memory.js";

export const HOUSEHOLD_START = "<!-- alfred:household-instructions -->";
export const HOUSEHOLD_END = "<!-- /alfred:household-instructions -->";

export interface PersonaSetupInput {
  name: string;
  address: string;
  instructions: string;
}

export interface PersonaSetupRecord extends PersonaSetupInput {
  completedAt: string;
}

const NAME_MAX = 80;
const INSTRUCTIONS_MAX = 4_000;

export function setupRecordPath(): string {
  return `${alfredDataRoot()}/setup.json`;
}

export function normalizeSetupInput(input: PersonaSetupInput): PersonaSetupInput | string {
  const name = oneLine(input.name);
  const address = oneLine(input.address);
  const instructions = (input.instructions ?? "")
    .replaceAll(HOUSEHOLD_START, "")
    .replaceAll(HOUSEHOLD_END, "")
    .trim()
    .slice(0, INSTRUCTIONS_MAX);
  if (!name) return "Tell Alfred your name.";
  if (!address) return "Tell Alfred how to address you.";
  if (name.length > NAME_MAX || address.length > NAME_MAX) return "Keep the name and form of address short.";
  return { name, address, instructions };
}

export function upsertUserProfile(userMd: string, name: string, address: string): string {
  const section = [
    "## Profile",
    "",
    `- **Name:** ${name}`,
    `- **What to call them:** ${address}`,
    "- **Pronouns:**",
    "- **Timezone:**",
    "- **Notes:**",
    "",
  ].join("\n");
  const match = /^## Profile\r?\n[\s\S]*?(?=^## )/m.exec(userMd);
  if (match) {
    return userMd.slice(0, match.index) + section + userMd.slice(match.index + match[0].length);
  }
  return `${userMd.trimEnd()}\n\n${section}`;
}

export function upsertHouseholdInstructions(soul: string, instructions: string): string {
  const body = instructions.trim();
  const without = stripHousehold(soul).trimEnd();
  if (!body) return `${without}\n`;
  const block = `${HOUSEHOLD_START}\n## Household instructions\n\n${body}\n${HOUSEHOLD_END}\n`;
  return `${without}\n\n${block}`;
}

export async function loadSetupRecord(): Promise<PersonaSetupRecord | null> {
  try {
    const parsed = JSON.parse(await readFile(setupRecordPath(), "utf8")) as Partial<PersonaSetupRecord>;
    if (!parsed.name || !parsed.address || !parsed.completedAt) return null;
    return {
      name: parsed.name,
      address: parsed.address,
      instructions: parsed.instructions ?? "",
      completedAt: parsed.completedAt,
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    throw err;
  }
}

export function setupRequired(): boolean {
  return process.env.ALFRED_REQUIRE_SETUP === "1";
}

export async function setupComplete(): Promise<boolean> {
  if (!setupRequired()) return true;
  return (await loadSetupRecord()) != null;
}

export async function applyPersonaSetup(input: PersonaSetupInput): Promise<PersonaSetupRecord> {
  const normalized = normalizeSetupInput(input);
  if (typeof normalized === "string") throw new Error(normalized);
  const dir = personaDirForProfile(activeProfileId());
  await ensurePersonaFiles(dir);
  const userPath = `${dir}/USER.md`;
  const soulPath = `${dir}/SOUL.md`;
  const userMd = await readFile(userPath, "utf8");
  const soul = await readFile(soulPath, "utf8");
  await writeFile(userPath, upsertUserProfile(userMd, normalized.name, normalized.address), "utf8");
  await writeFile(soulPath, upsertHouseholdInstructions(soul, normalized.instructions), "utf8");
  const record: PersonaSetupRecord = { ...normalized, completedAt: new Date().toISOString() };
  await mkdir(dirname(setupRecordPath()), { recursive: true });
  await writeFile(setupRecordPath(), `${JSON.stringify(record, null, 2)}\n`, "utf8");
  await chmod(setupRecordPath(), 0o600);
  process.env.BRIEFING_USER_NAME = normalized.name;
  return record;
}

export async function applyStoredUserName(): Promise<void> {
  const record = await loadSetupRecord();
  if (record) process.env.BRIEFING_USER_NAME = record.name;
}

function oneLine(value: string | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

function stripHousehold(soul: string): string {
  const start = soul.indexOf(HOUSEHOLD_START);
  const end = soul.indexOf(HOUSEHOLD_END);
  if (start === -1 || end === -1 || end < start) return soul;
  return soul.slice(0, start) + soul.slice(end + HOUSEHOLD_END.length);
}

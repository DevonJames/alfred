import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

export interface FriendCodeRecord {
  label: string;
  hash: string;
  createdAt: string;
  revokedAt: string | null;
}

export interface SessionRecord {
  token: string;
  label: string;
  expiresAt: string;
}

interface CodeFile {
  codes: FriendCodeRecord[];
}

interface SessionFile {
  sessions: SessionRecord[];
}

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function hashFriendCode(code: string): string {
  return createHash("sha256").update(normalizeCode(code)).digest("hex");
}

export function normalizeCode(code: string): string {
  return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function generateFriendCode(): string {
  const bytes = randomBytes(12);
  let raw = "";
  for (const byte of bytes) raw += ALPHABET[byte % ALPHABET.length];
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

export function codesMatch(storedHash: string, code: string): boolean {
  const next = Buffer.from(hashFriendCode(code), "hex");
  const prev = Buffer.from(storedHash, "hex");
  if (next.length !== prev.length) return false;
  return timingSafeEqual(next, prev);
}

export function newSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

function brokerDir(): string {
  const fromEnv = process.env.ALFRED_FRIEND_BROKER_DIR?.trim();
  if (fromEnv) return resolve(fromEnv);
  return resolve(process.cwd(), "../../data/friend-broker");
}

function codesPath(): string {
  return resolve(brokerDir(), "codes.json");
}

function sessionsPath(): string {
  return resolve(brokerDir(), "sessions.json");
}

async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return fallback;
    throw err;
  }
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
}

export async function issueFriendCode(label: string): Promise<string> {
  const name = label.trim();
  if (!name) throw new Error("Give the friend code a label, for example a first name.");
  const file = await readJson<CodeFile>(codesPath(), { codes: [] });
  const code = generateFriendCode();
  file.codes.push({
    label: name,
    hash: hashFriendCode(code),
    createdAt: new Date().toISOString(),
    revokedAt: null,
  });
  await writeJson(codesPath(), file);
  return code;
}

export async function revokeFriendCode(code: string): Promise<boolean> {
  const file = await readJson<CodeFile>(codesPath(), { codes: [] });
  const row = file.codes.find((item) => item.revokedAt == null && codesMatch(item.hash, code));
  if (!row) return false;
  row.revokedAt = new Date().toISOString();
  await writeJson(codesPath(), file);
  return true;
}

export async function lookupFriendCode(code: string): Promise<FriendCodeRecord | null> {
  const file = await readJson<CodeFile>(codesPath(), { codes: [] });
  return file.codes.find((item) => item.revokedAt == null && codesMatch(item.hash, code)) ?? null;
}

export async function loadSessions(): Promise<SessionRecord[]> {
  const file = await readJson<SessionFile>(sessionsPath(), { sessions: [] });
  const now = Date.now();
  return file.sessions.filter((session) => Date.parse(session.expiresAt) > now);
}

export async function saveSession(session: SessionRecord): Promise<void> {
  const sessions = await loadSessions();
  sessions.push(session);
  await writeJson(sessionsPath(), { sessions });
}

export async function validSession(token: string): Promise<boolean> {
  if (!token) return false;
  const sessions = await loadSessions();
  return sessions.some((session) => session.token === token);
}

/**
 * Friend installs never ship with vendor keys. A code issued by the owner's
 * broker is exchanged for a short-lived session. OpenAI calls go to the broker,
 * which adds the real key. LiveKit's agent worker still needs the project
 * secret in this process; it stays in memory and is not written to disk.
 */
import { chmod, readFile, writeFile } from "node:fs/promises";
import { alfredDataRoot } from "./data-root.js";

export interface FriendLiveKit {
  url: string;
  apiKey: string;
  apiSecret: string;
}

export interface FriendExchange {
  token: string;
  expiresAt: string;
  openaiBaseUrl: string;
  livekit: FriendLiveKit;
}

export function friendBrokerUrl(): string {
  return (process.env.ALFRED_FRIEND_BROKER ?? "").trim().replace(/\/$/, "");
}

export function friendBrokerPath(): string {
  return `${alfredDataRoot()}/broker-url`;
}

export async function resolveFriendBroker(): Promise<string> {
  try {
    const saved = (await readFile(friendBrokerPath(), "utf8")).trim().replace(/\/$/, "");
    if (saved) return saved;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") throw err;
  }
  return friendBrokerUrl();
}

export async function saveFriendBroker(url: string): Promise<string> {
  const clean = url.trim().replace(/\/$/, "");
  if (!/^https?:\/\//i.test(clean)) throw new Error("The broker address must start with http:// or https://.");
  await writeFile(friendBrokerPath(), `${clean}\n`, { encoding: "utf8", mode: 0o600 });
  await chmod(friendBrokerPath(), 0o600);
  process.env.ALFRED_FRIEND_BROKER = clean;
  return clean;
}

export function friendCodePath(): string {
  return `${alfredDataRoot()}/friend-code`;
}

export async function loadFriendCode(): Promise<string | null> {
  try {
    const code = (await readFile(friendCodePath(), "utf8")).trim();
    return code || null;
  } catch (err) {
    const errno = (err as NodeJS.ErrnoException).code;
    if (errno === "ENOENT") return null;
    throw err;
  }
}

export async function saveFriendCode(code: string): Promise<void> {
  await writeFile(friendCodePath(), `${code.trim()}\n`, { encoding: "utf8", mode: 0o600 });
  await chmod(friendCodePath(), 0o600);
}

export function parseFriendExchange(value: unknown): FriendExchange | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<FriendExchange>;
  const livekit = row.livekit;
  if (!row.token || !row.openaiBaseUrl || !livekit?.url || !livekit.apiKey || !livekit.apiSecret) {
    return null;
  }
  return {
    token: row.token,
    expiresAt: row.expiresAt ?? "",
    openaiBaseUrl: row.openaiBaseUrl.replace(/\/$/, ""),
    livekit: {
      url: livekit.url,
      apiKey: livekit.apiKey,
      apiSecret: livekit.apiSecret,
    },
  };
}

/** Apply a broker session to this process. Does not write the secrets. */
export function applyFriendExchange(session: FriendExchange): void {
  process.env.OPENAI_BASE_URL = session.openaiBaseUrl;
  process.env.OPENAI_API_KEY = session.token;
  process.env.LIVEKIT_URL = session.livekit.url;
  process.env.LIVEKIT_API_KEY = session.livekit.apiKey;
  process.env.LIVEKIT_API_SECRET = session.livekit.apiSecret;
  process.env.ALFRED_VOICE_STACK = "live";
}

export async function exchangeFriendCode(code: string): Promise<FriendExchange> {
  const broker = await resolveFriendBroker();
  if (!broker) throw new Error("Enter the broker address the owner sent with this Alfred.");
  let response: Response;
  try {
    response = await fetch(`${broker}/v1/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: code.trim() }),
    });
  } catch {
    throw new Error("Could not reach the owner's Alfred broker.");
  }
  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  if (!response.ok) {
    throw new Error(body?.error || "The owner refused this friend code.");
  }
  const session = parseFriendExchange(body);
  if (!session) throw new Error("The owner broker returned an unexpected answer.");
  applyFriendExchange(session);
  await saveFriendCode(code);
  return session;
}

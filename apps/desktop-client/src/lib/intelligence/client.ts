/**
 * Talk to the model machine. Prefer a direct HTTP address (same LAN, lower
 * latency). Fall back to the session the daemon opened outbound, which also
 * works through the alfrd.net relay.
 */
import { loadIntelligenceStore } from "./store.js";
import { commandWorkstation, listWorkstationSessions, type WorkstationSession } from "./sessions.js";

/** Loaded chat models only. Speech and embedding models stay off the Talk menu. */
export function isRunningChatLlm(model: { id: string; name?: string; running?: boolean }): boolean {
  if (!model.running) return false;
  return !/tts|whisper|embed|rerank/i.test(`${model.id} ${model.name ?? ""}`);
}

export type RemoteModel = {
  id: string;
  name: string;
  path: string;
  bytes: number;
  running: boolean;
  port?: number;
  health: string;
  contextSize?: number;
  mmprojPath?: string;
  lastFailure?: string;
  engine?: string;
};

export type RemoteStats = {
  hostname?: string;
  cpu?: { model?: string; cores?: number; usagePercent?: number; loadAverage?: number[] };
  memory?: { totalBytes: number; usedBytes: number; usagePercent: number };
  gpus?: Array<{ index: number; name: string; temperatureC?: number; utilizationPercent?: number; memoryUsedMb?: number; memoryTotalMb?: number }>;
  disks?: Array<{ path: string; usagePercent: number; totalBytes: number; usedBytes: number }>;
};

type CallResult = { status: number; body: unknown; via: "direct" | "session" };

function latestSession(): WorkstationSession | null {
  const sessions = listWorkstationSessions();
  return sessions.sort((a, b) => b.lastSeen - a.lastSeen)[0] ?? null;
}

async function httpCall(
  baseUrl: string,
  token: string,
  method: string,
  path: string,
  body: Record<string, unknown> | undefined,
  timeoutMs: number,
): Promise<CallResult> {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  const init: RequestInit = { method, headers, signal: AbortSignal.timeout(timeoutMs) };
  if (method !== "GET" && method !== "HEAD") {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body ?? {});
  }
  const url = new URL(path, baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  if (method === "GET" && body) {
    for (const [key, value] of Object.entries(body)) url.searchParams.set(key, String(value));
  }
  const res = await fetch(url, init);
  const payload = (await res.json().catch(() => ({}))) as unknown;
  return { status: res.status, body: payload, via: "direct" };
}

export async function callDaemon(
  method: string,
  path: string,
  body?: Record<string, unknown>,
  timeoutMs = 8_000,
): Promise<CallResult> {
  const store = await loadIntelligenceStore();
  const session = latestSession();
  const urls = [store.directUrl, ...(session?.listenUrls ?? [])].filter(Boolean);
  let lastError = "Workstation is offline";
  for (const url of urls) {
    try {
      const result = await httpCall(url, store.workstationToken, method, path, body, Math.min(timeoutMs, 4_000));
      if (result.status !== 401) return result;
      lastError = "The workstation rejected the token";
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }
  if (!session) {
    const error = new Error(lastError);
    throw error;
  }
  const result = await commandWorkstation(session.id, method, path, body ?? {}, timeoutMs);
  return { ...result, via: "session" };
}

export async function daemonHealth(): Promise<{ online: boolean; via?: "direct" | "session"; hostname?: string; version?: string; error?: string }> {
  try {
    const result = await callDaemon("GET", "/v1/health", undefined, 2_500);
    const body = result.body as { ok?: boolean; hostname?: string; version?: string };
    return { online: result.status === 200 && body.ok === true, via: result.via, hostname: body.hostname, version: body.version };
  } catch (err) {
    return { online: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function daemonModels(): Promise<RemoteModel[]> {
  const result = await callDaemon("GET", "/v1/models");
  const body = result.body as { models?: RemoteModel[] };
  return Array.isArray(body.models) ? body.models : [];
}

export async function daemonStats(): Promise<RemoteStats | null> {
  try {
    const result = await callDaemon("GET", "/v1/system/stats", undefined, 4_000);
    if (result.status !== 200) return null;
    return result.body as RemoteStats;
  } catch {
    return null;
  }
}

/** Pipe a chat or embeddings request to a reachable daemon. Null when only the command channel is up. */
export async function openDaemonStream(path: string, body: unknown): Promise<Response | null> {
  const store = await loadIntelligenceStore();
  const session = latestSession();
  const urls = [store.directUrl, ...(session?.listenUrls ?? [])].filter(Boolean);
  for (const url of urls) {
    try {
      const res = await fetch(`${url}${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${store.workstationToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(600_000),
      });
      if (res.status === 401) continue;
      return res;
    } catch {
      /* try the next address */
    }
  }
  return null;
}

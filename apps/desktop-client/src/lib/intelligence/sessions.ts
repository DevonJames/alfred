/**
 * Workstations that dialed out to this Alfred.
 * Commands wait here until the daemon's long-poll collects them.
 */
import { randomUUID } from "node:crypto";

export type WorkstationSession = {
  id: string;
  hostname: string;
  listenUrls: string[];
  version: string;
  lastSeen: number;
};

export type DaemonCommand = {
  id: string;
  method: string;
  path: string;
  body: Record<string, unknown>;
};

type Pending = {
  command: DaemonCommand;
  resolve: (result: { status: number; body: unknown }) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

const sessions = new Map<string, WorkstationSession>();
const inbox = new Map<string, DaemonCommand[]>();
const waiters = new Map<string, Array<(command: DaemonCommand | null) => void>>();
const pending = new Map<string, Pending>();

const SESSION_TTL_MS = 45_000;

export function resetIntelligenceSessions(): void {
  for (const item of pending.values()) {
    clearTimeout(item.timer);
    item.reject(new Error("reset"));
  }
  sessions.clear();
  inbox.clear();
  waiters.clear();
  pending.clear();
}

export function attachWorkstation(input: {
  hostname: string;
  listenUrls: string[];
  version: string;
}): WorkstationSession {
  const session: WorkstationSession = {
    id: randomUUID(),
    hostname: input.hostname.trim() || "workstation",
    listenUrls: input.listenUrls.map((url) => url.replace(/\/$/, "")).filter(Boolean),
    version: input.version.trim() || "unknown",
    lastSeen: Date.now(),
  };
  sessions.set(session.id, session);
  inbox.set(session.id, []);
  return session;
}

export function listWorkstationSessions(): WorkstationSession[] {
  const now = Date.now();
  return [...sessions.values()].filter((session) => now - session.lastSeen < SESSION_TTL_MS);
}

export function touchSession(sessionId: string): WorkstationSession | null {
  const session = sessions.get(sessionId);
  if (!session) return null;
  session.lastSeen = Date.now();
  return session;
}

export function takeCommand(sessionId: string, timeoutMs: number): Promise<DaemonCommand | null> {
  const session = touchSession(sessionId);
  if (!session) return Promise.reject(new Error("unknown session"));
  const queued = inbox.get(sessionId) ?? [];
  const next = queued.shift();
  if (next) return Promise.resolve(next);
  return new Promise((resolve) => {
    const list = waiters.get(sessionId) ?? [];
    const waiter = (command: DaemonCommand | null) => resolve(command);
    list.push(waiter);
    waiters.set(sessionId, list);
    const timer = setTimeout(() => {
      const current = waiters.get(sessionId) ?? [];
      waiters.set(
        sessionId,
        current.filter((item) => item !== waiter),
      );
      touchSession(sessionId);
      resolve(null);
    }, timeoutMs);
    timer.unref?.();
  });
}

export function completeCommand(sessionId: string, id: string, result: { status: number; body: unknown }): boolean {
  touchSession(sessionId);
  const item = pending.get(id);
  if (!item || item.command.id !== id) return false;
  clearTimeout(item.timer);
  pending.delete(id);
  item.resolve(result);
  return true;
}

export function commandWorkstation(
  sessionId: string,
  method: string,
  path: string,
  body: Record<string, unknown>,
  timeoutMs = 20_000,
): Promise<{ status: number; body: unknown }> {
  const session = sessions.get(sessionId);
  if (!session) return Promise.reject(new Error("Workstation is offline"));
  const command: DaemonCommand = { id: randomUUID(), method, path, body };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(command.id);
      reject(new Error("Workstation did not answer"));
    }, timeoutMs);
    timer.unref?.();
    pending.set(command.id, { command, resolve, reject, timer });
    const waiter = waiters.get(sessionId)?.shift();
    if (waiter) waiter(command);
    else inbox.get(sessionId)?.push(command);
  });
}

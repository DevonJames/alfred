/**
 * Desktop host client (PRD §8.5, §9, §11.2).
 *
 * Carries the *device* bearer in Authorization. When the active path is the
 * relay, the cloud token rides in X-Cloud-Token — Authorization stays reserved
 * for the device token end to end (§18.6).
 *
 * On a transport-level failure this rediscovers once and retries, so the app
 * survives the Mac changing networks without the user doing anything.
 */
import { ApiError, describeFailure } from "./cloud-api";
import { renewStoredLink } from "./cloud-identity";
import { desktopContext, useConnection } from "./connection";
import { isPathFailure, rediscover } from "./discovery";
import type {
  AskAnswer,
  AudioNote,
  AudioNoteJob,
  AudioNotePhoto,
  AudioNoteVideo,
  NoteUploadSession,
  ConversationTurn,
  AgendaBoard,
  AgendaCalendarEvent,
  AgendaTimeBlock,
  BriefingPayload,
  FitnessDayPlan,
  MedicineItem,
  MedicineLogMode,
  MedicinePeriod,
  MedicineSchedule,
  OpenAppleReminder,
  BriefingPrefs,
  BriefingPrefsCatalog,
  ConversationRecord,
  ConversationSummary,
  DesktopSettings,
  ForgetScope,
  Memory,
  MemoryGraphNodeDetail,
  MemoryGraphSnapshot,
  MemoryKind,
  ProvenanceChain,
  PublicCandidate,
  RebuildReport,
  Reminder,
  ChatTurnResponse,
  SessionEvent,
  SessionToken,
  VerifyReport,
} from "./types";

export { ApiError };

interface Options {
  method?: string;
  body?: unknown;
  form?: FormData;
  query?: Record<string, string | number | undefined>;
  /** Set false for the retry pass so one failure can't loop. */
  retry?: boolean;
  /** Skip JSON parsing — used for markdown reports and other plain-text bodies. */
  asText?: boolean;
}

function buildUrl(baseUrl: string, path: string, query?: Options["query"]): string {
  const url = `${baseUrl}${path}`;
  if (!query) return url;
  const params = Object.entries(query)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return params.length ? `${url}?${params.join("&")}` : url;
}

async function call<T>(path: string, options: Options = {}): Promise<T> {
  const context = desktopContext();
  if (!context) {
    throw new ApiError("not_connected", "This phone hasn't found your Mac yet.", 0);
  }

  const { method = "GET", body, form, query, retry = true, asText = false } = options;
  const headers: Record<string, string> = {};
  if (context.deviceToken) headers.Authorization = `Bearer ${context.deviceToken}`;
  if (context.cloudToken) headers["X-Cloud-Token"] = `Bearer ${context.cloudToken}`;
  // FormData sets its own multipart boundary; setting Content-Type breaks it.
  if (body !== undefined) headers["Content-Type"] = "application/json";

  let response: Response;
  try {
    response = await fetch(buildUrl(context.baseUrl, path, query), {
      method,
      headers,
      body: form ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
  } catch (err) {
    if (retry) return retryAfterRediscovery<T>(path, options);
    useConnection.getState().setMode("offline", "Lost the connection to your Mac.");
    throw new ApiError("network_error", (err as Error).message || "Could not reach your Mac", 0);
  }

  // Read as text first: the relay hub and the desktop both answer some failures
  // in plain text, and a swallowed body means a useless error message.
  const raw = response.status === 204 ? "" : await response.text().catch(() => "");
  let parsed: unknown = null;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    const [code, message] = describeFailure(parsed, raw, response.status);
    if (retry && isPathFailure(code, response.status)) {
      return retryAfterRediscovery<T>(path, options);
    }
    if (response.status === 401) {
      // Two different 401s meet here. The relay hub rejects an expired *cloud*
      // session before the desktop is ever reached — dropping the pairing over
      // that would be wrong, and would make the user re-pair for no reason.
      const fromRelayHub = code === "unauthorized" && context.baseUrl.includes("/proxy/");
      if (fromRelayHub) {
        if (retry) {
          try {
            const renewed = await renewStoredLink();
            if (renewed) return call<T>(path, { ...options, retry: false });
          } catch {
            /* fall through to the re-link message */
          }
        }
        throw new ApiError(
          "cloud_unauthorized",
          "Your link to the Mac expired. Enter the claim secret from the Mac to renew it.",
          401
        );
      }
      // Otherwise the desktop itself no longer honours this bearer.
      if (context.deviceToken) await useConnection.getState().unpairDevice();
    }
    throw new ApiError(code, message, response.status);
  }

  useConnection.getState().setMode(useConnection.getState().mode, null);
  if (asText) return raw as T;
  if (!raw) return undefined as T;

  const envelope = parsed as { data?: unknown } | null;
  return ((envelope && typeof envelope === "object" && "data" in envelope
    ? envelope.data
    : parsed) ?? null) as T;
}

async function retryAfterRediscovery<T>(path: string, options: Options): Promise<T> {
  try {
    await rediscover();
  } catch {
    useConnection.getState().setMode("offline", "Your Mac isn't reachable right now.");
    throw new ApiError("desktop_unreachable", "Your Mac isn't reachable right now.", 0);
  }
  return call<T>(path, { ...options, retry: false });
}

/** Absolute URL for an artifact or TTS clip on the current path. */
export function assetUrl(path: string | null | undefined): string | null {
  const context = desktopContext();
  if (!context || !path) return null;
  return path.startsWith("http") ? path : `${context.baseUrl}${path}`;
}

export function assetHeaders(): Record<string, string> {
  const context = desktopContext();
  if (!context) return {};
  const headers: Record<string, string> = {};
  if (context.deviceToken) headers.Authorization = `Bearer ${context.deviceToken}`;
  if (context.cloudToken) headers["X-Cloud-Token"] = `Bearer ${context.cloudToken}`;
  return headers;
}

/**
 * The Mac answers, but this feature isn't in its build yet.
 *
 * The desktop client currently ships connectivity only — pairing and the memory
 * HTTP surface are explicit follow-ons. That is a different thing from "your Mac
 * is unreachable", and the UI must not blame the network for it.
 */
export function isNotBuiltYet(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 501);
}

/**
 * One sentence the user can act on. `whenUnreachable` is the screen's own
 * phrasing for a dead path; everything else is described accurately rather than
 * collapsed into "something went wrong".
 */
export function desktopErrorMessage(error: unknown, whenUnreachable: string): string {
  if (isNotBuiltYet(error)) {
    return "Your Mac is connected, but this part of Alfred isn't in its build yet. It arrives with the desktop's memory update.";
  }
  if (error instanceof ApiError) {
    if (error.status === 0 || error.code === "desktop_unreachable") return whenUnreachable;
    if (error.code === "cloud_unauthorized") return error.message;
    if (error.status === 401 || error.status === 403) {
      return "Your Mac turned this phone away. You may need to pair it again from Settings.";
    }
    return error.message;
  }
  return whenUnreachable;
}

// ---------------------------------------------------------------------------
// Pairing — runs before a device token exists, so it takes an explicit base URL
// ---------------------------------------------------------------------------

export interface DesktopInfo {
  desktopClientId: string;
  desktopClientName: string;
  claimSecret: string | null;
  relayConnected: boolean;
  cloudUrl: string | null;
}

/**
 * `GET /connect/info` on the desktop client — unauthenticated, and the only
 * place the claim secret is ever readable. It returns product names alongside
 * the control plane's `serverId` / `serverName` aliases; we accept either, and
 * either a bare body or a `{ data }` envelope.
 *
 * The secret is used once, in memory, to claim the Mac. It is never persisted
 * and never logged.
 */
export async function fetchDesktopInfo(
  baseUrl: string,
  cloudToken?: string | null
): Promise<DesktopInfo> {
  const url = `${baseUrl.replace(/\/$/, "")}/connect/info`;
  const headers: Record<string, string> = {};
  if (baseUrl.includes("/proxy/") && cloudToken) headers["X-Cloud-Token"] = `Bearer ${cloudToken}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  let response: Response;
  try {
    response = await fetch(url, { headers, signal: controller.signal });
  } catch (err) {
    throw new ApiError("unreachable", (err as Error).message || "No answer from that address", 0);
  } finally {
    clearTimeout(timer);
  }

  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !payload) {
    throw new ApiError(
      (payload?.error as string) ?? "probe_failed",
      (payload?.message as string) ?? `That address answered with ${response.status}`,
      response.status
    );
  }

  const info = ((payload.data as Record<string, unknown>) ?? payload) as Record<string, unknown>;
  const id = (info.desktopClientId ?? info.serverId) as string | undefined;
  if (!id) {
    throw new ApiError("not_a_desktop", "That address answered, but it isn't an Alfred desktop.", 0);
  }

  return {
    desktopClientId: id,
    desktopClientName: ((info.desktopClientName ?? info.serverName) as string) || "Alfred",
    claimSecret: (info.claimSecret as string) ?? null,
    relayConnected: Boolean(info.relayConnected),
    cloudUrl: (info.cloudUrl as string) ?? null,
  };
}

async function pairCall<T>(baseUrl: string, path: string, body: unknown, cloudToken: string | null) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (baseUrl.includes("/proxy/") && cloudToken) headers["X-Cloud-Token"] = `Bearer ${cloudToken}`;

  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const raw = await response.text().catch(() => "");
  let parsed: unknown = null;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    const [code, message] = describeFailure(parsed, raw, response.status);
    throw new ApiError(code === "request_failed" ? "pair_failed" : code, message, response.status);
  }

  const envelope = parsed as { data?: unknown } | null;
  return (envelope && typeof envelope === "object" && "data" in envelope
    ? envelope.data
    : parsed) as T;
}

/**
 * The pairing contract is snake_case (§6.3) while the rest of the desktop
 * surface is camel. Rather than pick a side, requests are sent exactly as
 * documented and responses are read either way — a desktop that answers in
 * camelCase still pairs.
 */
function pick<T>(body: Record<string, unknown>, ...names: string[]): T | undefined {
  for (const name of names) {
    if (body[name] !== undefined && body[name] !== null) return body[name] as T;
  }
  return undefined;
}

export async function requestPairing(
  baseUrl: string,
  deviceName: string,
  cloudToken: string | null,
  appVersion = "1.0.0",
  deviceType: "ios" | "robot" = "ios"
): Promise<{ deviceId: string; expiresInSeconds: number; devPin?: string; autoPaired: boolean }> {
  const raw = await pairCall<Record<string, unknown>>(
    baseUrl,
    "/pair/request",
    { device: { name: deviceName, device_type: deviceType, app_version: appVersion } },
    cloudToken
  );
  const body = raw ?? {};
  const deviceId = pick<string>(body, "device_id", "deviceId");
  if (!deviceId) {
    throw new ApiError("pair_failed", "Your Mac started pairing but didn't say which device.", 0);
  }
  return {
    deviceId,
    expiresInSeconds: pick<number>(body, "expires_in_seconds", "expiresInSeconds") ?? 300,
    // Some hosts echo the PIN for their own display; a real Mac shows it there,
    // not here, so it is only ever surfaced as a sandbox affordance.
    devPin: pick<string>(body, "pin", "devPin"),
    autoPaired: Boolean(pick<boolean>(body, "auto_paired", "autoPaired")),
  };
}

export async function confirmPairing(
  baseUrl: string,
  deviceId: string,
  pin: string,
  cloudToken: string | null
): Promise<{ deviceId: string; deviceToken: string; profileId: string; serverName: string }> {
  const raw = await pairCall<Record<string, unknown>>(
    baseUrl,
    "/pair/confirm",
    { device_id: deviceId, pin: pin.trim() },
    cloudToken
  );
  const body = raw ?? {};
  const token = pick<string>(body, "token", "deviceToken", "device_token");
  if (!token) {
    throw new ApiError("pair_failed", "Your Mac accepted the PIN but didn't issue a key.", 0);
  }
  return {
    deviceId: pick<string>(body, "device_id", "deviceId") ?? deviceId,
    deviceToken: token,
    // Not in the documented response; the desktop's own settings supply it once
    // the connection is authenticated, so an absent value is not a failure.
    profileId: pick<string>(body, "profileId", "profile_id") ?? "",
    serverName: pick<string>(body, "server_name", "serverName") ?? "Alfred",
  };
}

/** §6.3: unpairing is a DELETE on this phone's device id. */
export function revokePairing() {
  const deviceId = useConnection.getState().deviceId;
  if (!deviceId) return Promise.resolve();
  return call<void>(`/pair/${encodeURIComponent(deviceId)}`, { method: "DELETE" });
}

// ---------------------------------------------------------------------------
// Session + conversation (§9)
// ---------------------------------------------------------------------------

/**
 * Mint a join token. The desktop answers `{ url, room, identity, token }` when
 * LiveKit is configured, and the voice guide is explicit that the transport is
 * decided by what came back — the presence of a URL and a token — rather than
 * by any field the client hopes to find (§10).
 */
function parseVoiceStack(raw: unknown): import("./types").VoiceStack | null {
  if (raw === "live2" || raw === "speech-engine") return "live2";
  if (raw === "live" || raw === "gpt-live" || raw === "gptlive") return "live";
  if (raw === "cascade" || raw === "cascaded") return "cascade";
  return null;
}

export function sessionToken(
  mode: "voice" | "text" = "voice",
  opts: { join?: "robot"; dispatch?: boolean } = {},
) {
  return call<Record<string, unknown>>("/api/session/token", {
    method: "POST",
    body: {
      mode,
      client: "ios",
      ...(opts.join ? { join: opts.join } : {}),
      ...(opts.dispatch === false ? { dispatch: false } : {}),
    },
  }).then((body): SessionToken => {
    const url = pick<string>(body, "url", "livekitUrl", "livekit_url") ?? null;
    const token = pick<string>(body, "token", "accessToken", "access_token") ?? null;
    return {
      ...(body as unknown as SessionToken),
      sessionId: String(pick<string>(body, "sessionId", "session_id", "room") ?? ""),
      room: String(pick<string>(body, "room", "roomName", "room_name") ?? ""),
      identity: String(pick<string>(body, "identity", "participantIdentity") ?? ""),
      url,
      token,
      transport: url && token ? "livekit" : "http-capture",
      voiceStack: parseVoiceStack(body.voiceStack ?? body.voice_stack),
      agentName: pick<string>(body, "agentName", "agent_name") ?? null,
    };
  });
}

export interface SessionStatus {
  /** Null when the desktop build predates the LiveKit status fields. */
  livekitConfigured: boolean | null;
  room: string | null;
  /** Null when desktop predates agent presence checks. */
  agentPresent: boolean | null;
  /**
   * Offline / setup hint from the Mac.
   * Cascade: run `make alfred`. Live: run `make alfred VOICE=live`.
   */
  agentHint: string | null;
  /** Which voice worker the Mac is serving; null on older desktops. */
  voiceStack: import("./types").VoiceStack | null;
  sessionId: string | null;
  state: string | null;
}

export function sessionStatus() {
  return call<Record<string, unknown>>("/api/session/status").then(
    (body): SessionStatus => ({
      livekitConfigured:
        typeof body.livekitConfigured === "boolean"
          ? body.livekitConfigured
          : typeof body.livekit_configured === "boolean"
            ? (body.livekit_configured as boolean)
            : null,
      room: pick<string>(body, "room", "roomName", "room_name") ?? null,
      agentPresent:
        typeof body.agentPresent === "boolean"
          ? body.agentPresent
          : typeof body.agent_present === "boolean"
            ? (body.agent_present as boolean)
            : null,
      agentHint: pick<string>(body, "agentHint", "agent_hint") ?? null,
      voiceStack: parseVoiceStack(body.voiceStack ?? body.voice_stack),
      sessionId: pick<string>(body, "sessionId", "session_id") ?? null,
      state: pick<string>(body, "state") ?? null,
    })
  );
}

export function endSession(sessionId?: string) {
  return call<{ ended: boolean }>("/api/session/end", { method: "POST", body: { sessionId } });
}

export function interruptSession(reason = "user_barge_in") {
  return call<{ acknowledged: boolean }>("/api/session/interrupt", {
    method: "POST",
    body: { reason },
  });
}

export function memorySettingsState() {
  return call<{
    projects?: Array<{ id: string; name: string }>;
    embeddingProvider?: string;
  }>("/settings/memory/state");
}

export function sendTurn(
  text: string,
  opts: {
    sessionId?: string;
    source?: "voice" | "text";
    memoryScope?: { projectId?: string; mode?: "global" | "none" };
  } = {},
) {
  return call<Record<string, unknown>>("/api/conversation/turn", {
    method: "POST",
    body: {
      text,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      // Desktop SessionOrchestrator accepts either; keep both for older builds.
      source: opts.source ?? "text",
      channel: opts.source ?? "text",
      sessionId: opts.sessionId,
      memoryScope: opts.memoryScope,
    },
  }).then((body): ChatTurnResponse => {
    const recentRaw = body.recentTurns ?? body.recent_turns;
    const recentTurns = Array.isArray(recentRaw)
      ? (recentRaw as ChatTurnResponse["recentTurns"])
      : undefined;
    return {
      sessionId: String(pick<string>(body, "sessionId", "session_id") ?? opts.sessionId ?? ""),
      assistantText: pick<string>(body, "assistantText", "assistant_text") ?? undefined,
      recentTurns,
      state: pick<string>(body, "state") ?? undefined,
      userTurn: (body.userTurn ?? body.user_turn) as ConversationTurn | undefined,
      assistantTurn: (body.assistantTurn ?? body.assistant_turn) as ConversationTurn | undefined,
    };
  });
}

/*
 * There is deliberately no audio-upload turn here. Spoken input goes over the
 * LiveKit room to the agent on the Mac (see src/lib/voice/) — uploading a clip
 * to the desktop is not a route that exists, and not the architecture.
 */

export function conversationEvents(since: number, sessionId?: string) {
  return call<{
    sessionId: string | null;
    state: string;
    events: SessionEvent[];
    cursor: number;
  }>("/api/conversation/events", { query: { since, sessionId } });
}

export function transcript(sessionId?: string) {
  return call<{ sessionId: string | null; turns: ConversationTurn[] }>(
    "/api/conversation/transcript",
    { query: { sessionId } }
  );
}

export function reportHeard(turnId: string) {
  return call<void>("/api/conversation/heard", { method: "POST", body: { turnId } });
}

// ---------------------------------------------------------------------------
// Memory (§11.2)
// ---------------------------------------------------------------------------

/**
 * The desktop's memory API is new and its field naming isn't settled — the
 * pairing routes already speak snake_case while the rest is camel. An id that
 * doesn't survive the trip is the expensive one: it breaks the link to the
 * detail screen and turns "mark done" into PATCH /api/memory/undefined. So read
 * the plausible spellings and guarantee the shape the screens rely on.
 */
function normalizeMemory(raw: unknown): Memory {
  const body = (raw ?? {}) as Record<string, unknown>;
  const array = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

  return {
    ...(body as unknown as Memory),
    // `recordId` and `memoryId` are the same DID as `id`; /api/memory/due sends
    // all three, older builds sent only recordId.
    id: String(
      pick<string>(body, "id", "memoryId", "memory_id", "recordId", "record_id", "uuid") ?? ""
    ),
    title: String(pick<string>(body, "title", "name", "text", "summary") ?? "Untitled"),
    summary: String(pick<string>(body, "summary") ?? ""),
    needsResolution: array(body.needsResolution ?? body.needs_resolution),
    artifacts: array(body.artifacts),
    assertions: array(body.assertions),
    related: array(body.related),
    reminder: normalizeReminder(body),
    overdue: Boolean(pick(body, "overdue", "is_overdue")),
  };
}

/**
 * A memory package nests its reminder; /api/memory/due flattens it, putting
 * `dueAt` / `remindAt` / `dateOnly` on the record itself. Both have to end up
 * as the same object, or Brief renders due rows with no date on them.
 */
function normalizeReminder(body: Record<string, unknown>): Reminder | null {
  const nested = body.reminder as Record<string, unknown> | null | undefined;
  const source = nested ?? body;
  const dueAt = pick<string>(source, "dueAt", "due_at", "remindAt", "remind_at");
  // No nested object and no date means this simply isn't a reminder.
  if (!nested && !dueAt) return null;

  return {
    // Only a nested object is safe to spread; the flat form would drag the
    // whole memory record's fields in with it.
    ...((nested ?? {}) as unknown as Reminder),
    timezone: String(pick<string>(source, "timezone") ?? ""),
    dueAt: dueAt ?? "",
    dateOnly: Boolean(pick(source, "dateOnly", "date_only")),
    status: (pick<Reminder["status"]>(source, "status") ?? "pending") as Reminder["status"],
    snoozedUntil: pick<string>(source, "snoozedUntil", "snoozed_until") ?? null,
    surfacedAt: pick<string>(source, "surfacedAt", "surfaced_at") ?? null,
  };
}

const normalizeMemories = (raw: unknown): Memory[] =>
  Array.isArray(raw) ? raw.map(normalizeMemory) : [];

export function addMemory(text: string, sourceKind: "voice" | "text" | "artifact" | "share" = "text") {
  return call<{ memory: Memory; createdEntities: { id: string; title: string }[]; durable: boolean }>(
    "/api/memory",
    {
      method: "POST",
      body: { text, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, sourceKind },
    }
  ).then((result) => ({ ...result, memory: normalizeMemory(result.memory) }));
}

export function addMemoryWithFiles(
  text: string,
  files: { uri: string; name: string; mimeType: string }[]
) {
  const form = new FormData();
  form.append("text", text);
  form.append("timezone", Intl.DateTimeFormat().resolvedOptions().timeZone);
  form.append("sourceKind", "artifact");
  for (const file of files) {
    form.append("files", { uri: file.uri, name: file.name, type: file.mimeType } as unknown as Blob);
  }
  return call<{ memory: Memory; createdEntities: { id: string; title: string }[]; durable: boolean }>(
    "/api/memory",
    { method: "POST", form }
  ).then((result) => ({ ...result, memory: normalizeMemory(result.memory) }));
}

export function searchMemory(query: string, opts: { limit?: number; kinds?: MemoryKind[] } = {}) {
  return call<{ interpretedAs?: string; results?: Memory[]; items?: unknown[] }>("/api/memory/search", {
    method: "POST",
    body: { query, limit: opts.limit ?? 20, kinds: opts.kinds },
  }).then((result) => {
    const rawResults = result.results ?? result.items ?? [];
    return {
      interpretedAs: result.interpretedAs ?? `meaning close to “${query.trim()}”`,
      results: normalizeMemories(rawResults),
    };
  });
}

export function askMemory(query: string) {
  return call<{
    answer?: string | null;
    confidence?: string;
    interpretedAs?: string;
    sources?: AskAnswer["sources"];
    items?: Array<{ id?: string; content?: string; relevance?: number }>;
  }>("/api/memory/ask", {
    method: "POST",
    body: { query, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
  }).then((result) => {
    const confidenceMap: Record<string, AskAnswer["confidence"]> = {
      high: "remembered",
      remembered: "remembered",
      confirmed: "remembered",
      medium: "likely",
      likely: "likely",
      low: "ambiguous",
      ambiguous: "ambiguous",
      inferred: "inferred",
      unknown: "unknown",
    };
    const sources =
      result.sources?.map((s) => ({
        ...s,
        id: String(s.id ?? ""),
        title: String(s.title ?? "Untitled"),
        kind: (s.kind ?? "note") as MemoryKind,
        score: Number(s.score ?? 0),
        via: String(s.via ?? "semantic"),
        occurredAt: s.occurredAt ?? null,
        assertionIds: Array.isArray(s.assertionIds) ? s.assertionIds : [],
      })) ??
      (result.items ?? []).map((item) => ({
        id: String(item.id ?? ""),
        title: String(item.content ?? "Untitled").slice(0, 80),
        kind: "note" as MemoryKind,
        score: Number(item.relevance ?? 0),
        via: "semantic",
        occurredAt: null,
        assertionIds: [] as string[],
      }));

    return {
      answer: String(result.answer ?? "").trim() || "I don't know from what you've told me.",
      confidence: confidenceMap[String(result.confidence ?? "").toLowerCase()] ?? "unknown",
      interpretedAs: result.interpretedAs ?? query,
      sources: sources.filter((s) => s.id),
    } satisfies AskAnswer;
  });
}

export function correctMemory(memoryId: string, correction: string, assertionId?: string) {
  return call<{
    memory: Memory;
    newAssertionId: string;
    supersededAssertionId: string | null;
    revision: number;
  }>("/api/memory/correct", {
    method: "POST",
    body: {
      memoryId,
      correction,
      assertionId,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
  }).then((result) => ({ ...result, memory: normalizeMemory(result.memory) }));
}

export function forgetMemory(id: string, scope: ForgetScope) {
  return call<{ id: string; scope: ForgetScope; removed: Record<string, number>; kept: string[] }>(
    `/api/memory/${encodeURIComponent(id)}`,
    { method: "DELETE", query: { scope } }
  );
}

export function recentMemories(limit = 20) {
  return call<{ memories: Memory[] }>("/api/memory/recent", { query: { limit } }).then(
    (result) => ({ memories: normalizeMemories(result.memories) })
  );
}

export function getEntity(id: string) {
  return call<{ memory: Memory }>(`/api/memory/entity/${encodeURIComponent(id)}`).then(
    (result) => ({ memory: normalizeMemory(result.memory) })
  );
}

export function getEpisode(id: string) {
  return call<{ memory: Memory }>(`/api/memory/episode/${encodeURIComponent(id)}`)
    .catch(async (error) => {
      // Older desktop builds only had GET /api/memory/:id (revision blob).
      if (!(error instanceof ApiError) || (error.status !== 404 && error.status !== 501)) {
        throw error;
      }
      const raw = await call<Record<string, unknown>>(`/api/memory/${encodeURIComponent(id)}`);
      return { memory: normalizeMemory(raw?.record ?? raw) };
    })
    .then((result) => ({ memory: normalizeMemory(result.memory) }));
}

export function getProvenance(assertionId: string) {
  return call<ProvenanceChain>(
    `/api/memory/assertion/${encodeURIComponent(assertionId)}/provenance`
  );
}

export function resolveAmbiguity(memoryId: string, field: string, answer: string) {
  return call<{ memory: Memory }>(`/api/memory/${encodeURIComponent(memoryId)}/resolve`, {
    method: "POST",
    body: { field, answer },
  }).then((result) => ({ memory: normalizeMemory(result.memory) }));
}

export function dueReminders(date?: string) {
  return call<{ date: string; timezone: string; reminders: Memory[] }>("/api/memory/due", {
    query: { date, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
  }).then((result) => ({ ...result, reminders: normalizeMemories(result.reminders) }));
}

export function markReminderSurfaced(id: string) {
  return call<{ id: string; surfacedAt: string }>(
    `/api/memory/${encodeURIComponent(id)}/reminder/surfaced`,
    { method: "POST" }
  );
}

export function setReminderStatus(
  id: string,
  status: "completed" | "dismissed" | "snoozed" | "pending",
  snoozedUntil?: string
) {
  return call<{ id: string; status: string; revisionUnchanged: boolean }>(
    `/api/memory/${encodeURIComponent(id)}/reminder/status`,
    { method: "POST", body: { status, snoozedUntil } }
  );
}

export function verifyMemory() {
  return call<VerifyReport>("/api/memory/verify", { method: "POST" });
}

export function rebuildIndexes() {
  return call<RebuildReport>("/api/memory/rebuild-indexes", { method: "POST" });
}

export function fetchMemoryGraph(opts: { artifacts?: boolean; rebuild?: boolean } = {}) {
  return call<MemoryGraphSnapshot>("/api/memory/graph", {
    query: {
      artifacts: opts.artifacts ? "1" : undefined,
      rebuild: opts.rebuild ? "1" : undefined,
    },
  });
}

export function fetchMemoryGraphNode(id: string) {
  return call<MemoryGraphNodeDetail>(`/api/memory/graph/node/${encodeURIComponent(id)}`);
}

export function listAudioNotes() {
  return call<{ notes: AudioNote[] }>("/api/notes").then((body) => body.notes ?? []);
}

export function getAudioNote(id: string) {
  return call<{ note: AudioNote }>(`/api/notes/${encodeURIComponent(id)}`).then((body) => body.note);
}

export function getNoteReport(id: string, view: "brief" | "expanded" = "brief") {
  return call<string>(`/api/notes/${encodeURIComponent(id)}/report`, {
    query: { view },
    asText: true,
  });
}

export function getAudioNoteJob(jobId: string) {
  return call<{ job: AudioNoteJob }>(`/api/notes/jobs/${encodeURIComponent(jobId)}`).then(
    (body) => body.job
  );
}

export function retryAudioNoteDetails(id: string) {
  return call<{ note: AudioNote }>(`/api/notes/${encodeURIComponent(id)}/retry-details`, {
    method: "POST",
  }).then((body) => body.note);
}

export function expandAudioNoteDetails(id: string) {
  return call<{ note: AudioNote }>(`/api/notes/${encodeURIComponent(id)}/expand-details`, {
    method: "POST",
  }).then((body) => body.note);
}

export function updateAudioNoteDetails(
  id: string,
  patch: {
    title?: string;
    summary?: string;
    takeaways?: string[];
    nextSteps?: Array<{ text: string; assignee?: string; dueDate?: string }>;
    openQuestions?: string[];
    attendees?: string[];
    location?: string | null;
    expandedSummary?: string | null;
    expandedTakeaways?: string[];
  },
) {
  return call<{ note: AudioNote }>(`/api/notes/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: patch,
  }).then((body) => body.note);
}

export interface NoteBrief {
  speech: string;
  hash: string;
  audioUrl: string;
  mimeType: string;
  byteLength: number;
}

export function createNoteBrief(id: string, view: "brief" | "expanded" = "brief") {
  return call<{ brief: NoteBrief }>(`/api/notes/${encodeURIComponent(id)}/brief-me`, {
    method: "POST",
    body: { view },
  }).then((body) => body.brief);
}

export function getNoteBriefAudioMeta(id: string, hash: string) {
  return call<{
    audio: {
      filename: string;
      mimeType: string;
      byteLength: number;
      totalChunks: number;
      chunkSize: number;
      hash: string;
    };
  }>(`/api/notes/${encodeURIComponent(id)}/brief-me/audio/meta`, {
    query: { hash },
  }).then((body) => body.audio);
}

export function getNoteBriefAudioChunk(id: string, hash: string, index: number) {
  return call<{
    chunk: { index: number; data: string; totalChunks: number; byteLength: number };
  }>(`/api/notes/${encodeURIComponent(id)}/brief-me/audio/chunks/${index}`, {
    query: { hash },
  }).then((body) => body.chunk);
}

export function retryAudioNoteTranscript(id: string) {
  return call<{ job: AudioNoteJob }>(`/api/notes/${encodeURIComponent(id)}/retry-transcript`, {
    method: "POST",
  }).then((body) => body.job);
}

export function createNoteUploadSession(opts: {
  filename: string;
  mimeType?: string;
  byteLength: number;
  title?: string;
  template?: string;
  attendees?: string[];
  durationSeconds?: number;
  expectedVideos?: number;
  expectedAsides?: number;
  projectId?: string;
}) {
  return call<{ upload: NoteUploadSession }>("/api/notes/uploads", {
    method: "POST",
    body: opts,
  }).then((body) => body.upload);
}

export function getNoteUploadSession(uploadId: string) {
  return call<{ upload: NoteUploadSession }>(`/api/notes/uploads/${encodeURIComponent(uploadId)}`).then(
    (body) => body.upload
  );
}

export function putNoteUploadChunk(uploadId: string, index: number, data: string) {
  return call<{ upload: NoteUploadSession }>(
    `/api/notes/uploads/${encodeURIComponent(uploadId)}/chunks/${index}`,
    { method: "PUT", body: { data } }
  ).then((body) => body.upload);
}

export function classifyAsideSignoff(
  text: string,
  recent: string[] = [],
  scene: "meeting" | "talk" = "meeting",
) {
  return call<{ end: boolean }>("/api/notes/aside-signoff", {
    method: "POST",
    body: { text, recent, scene },
  });
}

export function attachNoteAsides(
  noteId: string,
  asides: Array<{
    offsetSeconds: number;
    audioFileOffsetSeconds: number;
    durationSeconds: number;
    transcript: string;
  }>,
) {
  return call<{ asides: unknown[] }>(`/api/notes/${encodeURIComponent(noteId)}/asides`, {
    method: "POST",
    body: { asides },
  });
}

export function completeNoteUploadSession(uploadId: string) {
  return call<{ note?: AudioNote; job?: AudioNoteJob; upload: NoteUploadSession }>(
    `/api/notes/uploads/${encodeURIComponent(uploadId)}/complete`,
    { method: "POST" }
  );
}

export function getNoteAudioMeta(id: string) {
  return call<{
    audio: {
      filename: string;
      mimeType: string;
      byteLength: number;
      totalChunks: number;
      chunkSize: number;
    };
  }>(`/api/notes/${encodeURIComponent(id)}/audio/meta`).then((body) => body.audio);
}

export function uploadNotePhoto(
  noteId: string,
  opts: {
    image: string;
    filename: string;
    mimeType: string;
    offsetSeconds: number;
    capturedAt?: string;
    sourceVideoId?: string;
  },
) {
  return call<{ photo: AudioNotePhoto }>(`/api/notes/${encodeURIComponent(noteId)}/photos`, {
    method: "POST",
    body: opts,
  }).then((body) => body.photo);
}

export function getNotePhotoMeta(noteId: string, photoId: string) {
  return call<{
    photo: {
      filename: string;
      mimeType: string;
      byteLength: number;
      totalChunks: number;
      chunkSize: number;
    };
  }>(`/api/notes/${encodeURIComponent(noteId)}/photos/${encodeURIComponent(photoId)}/meta`).then(
    (body) => body.photo,
  );
}

export function getNotePhotoChunk(noteId: string, photoId: string, index: number) {
  return call<{
    chunk: { index: number; data: string; totalChunks: number; byteLength: number };
  }>(
    `/api/notes/${encodeURIComponent(noteId)}/photos/${encodeURIComponent(photoId)}/chunks/${index}`,
  ).then((body) => body.chunk);
}

export function createNoteVideoUpload(
  noteId: string,
  opts: {
    filename: string;
    mimeType: string;
    byteLength: number;
    offsetSeconds: number;
    durationSeconds: number;
    audioFileOffsetSeconds: number;
    capturedAt?: string;
  },
) {
  return call<{ upload: NoteUploadSession }>(`/api/notes/${encodeURIComponent(noteId)}/videos`, {
    method: "POST",
    body: opts,
  }).then((body) => body.upload);
}

export function getNoteVideoUpload(noteId: string, uploadId: string) {
  return call<{ upload: NoteUploadSession }>(
    `/api/notes/${encodeURIComponent(noteId)}/videos/uploads/${encodeURIComponent(uploadId)}`,
  ).then((body) => body.upload);
}

export function putNoteVideoChunk(noteId: string, uploadId: string, index: number, data: string) {
  return call<{ upload: NoteUploadSession }>(
    `/api/notes/${encodeURIComponent(noteId)}/videos/uploads/${encodeURIComponent(uploadId)}/chunks/${index}`,
    { method: "PUT", body: { data } },
  ).then((body) => body.upload);
}

export function completeNoteVideoUpload(noteId: string, uploadId: string) {
  return call<{ video: AudioNoteVideo; upload: NoteUploadSession }>(
    `/api/notes/${encodeURIComponent(noteId)}/videos/uploads/${encodeURIComponent(uploadId)}/complete`,
    { method: "POST" },
  );
}

export function uploadNoteVideo(
  noteId: string,
  opts: {
    video: string;
    filename: string;
    mimeType: string;
    offsetSeconds: number;
    durationSeconds: number;
    audioFileOffsetSeconds: number;
    capturedAt?: string;
  },
) {
  return call<{ video: AudioNoteVideo }>(`/api/notes/${encodeURIComponent(noteId)}/videos/direct`, {
    method: "POST",
    body: opts,
  }).then((body) => body.video);
}

export function getNoteVideoMeta(noteId: string, videoId: string) {
  return call<{
    video: {
      filename: string;
      mimeType: string;
      byteLength: number;
      totalChunks: number;
      chunkSize: number;
    };
  }>(`/api/notes/${encodeURIComponent(noteId)}/videos/${encodeURIComponent(videoId)}/meta`).then(
    (body) => body.video,
  );
}

export function getNoteVideoChunk(noteId: string, videoId: string, index: number) {
  return call<{
    chunk: { index: number; data: string; totalChunks: number; byteLength: number };
  }>(
    `/api/notes/${encodeURIComponent(noteId)}/videos/${encodeURIComponent(videoId)}/chunks/${index}`,
  ).then((body) => body.chunk);
}

export function getNoteAudioChunk(id: string, index: number) {
  return call<{
    chunk: { index: number; data: string; totalChunks: number; byteLength: number };
  }>(`/api/notes/${encodeURIComponent(id)}/audio/chunks/${index}`).then((body) => body.chunk);
}

export function createAudioNoteFromFile(opts: {
  uri: string;
  filename?: string;
  mimeType?: string;
  title?: string;
  template?: string;
  attendees?: string[];
  projectId?: string;
  durationSeconds?: number;
  durationMode: "short" | "long";
  expectedVideos?: number;
  expectedAsides?: number;
}) {
  const form = new FormData();
  form.append("audio", {
    uri: opts.uri,
    name: opts.filename ?? "recording.m4a",
    type: opts.mimeType ?? "audio/mp4",
  } as unknown as Blob);
  if (opts.template) form.append("template", opts.template);
  if (opts.title?.trim()) form.append("title", opts.title.trim());
  if (opts.projectId?.trim()) form.append("projectId", opts.projectId.trim());
  if (opts.attendees?.length) form.append("attendees", JSON.stringify(opts.attendees));
  if (opts.durationSeconds && opts.durationSeconds > 0) {
    form.append("durationSeconds", String(Math.round(opts.durationSeconds)));
  }
  if (opts.expectedVideos && opts.expectedVideos > 0) {
    form.append("expectedVideos", String(Math.round(opts.expectedVideos)));
  }
  if (opts.expectedAsides && opts.expectedAsides > 0) {
    form.append("expectedAsides", String(Math.round(opts.expectedAsides)));
  }

  const path = opts.durationMode === "long" ? "/api/notes/from-audio-async" : "/api/notes/from-audio";
  return call<{ note?: AudioNote; job?: AudioNoteJob }>(path, { method: "POST", form });
}

export async function waitForAudioNoteJob(
  jobId: string,
  onProgress?: (job: AudioNoteJob) => void,
): Promise<AudioNoteJob> {
  const started = Date.now();
  const timeoutMs = 3 * 60 * 60 * 1000;
  while (Date.now() - started < timeoutMs) {
    const job = await getAudioNoteJob(jobId);
    onProgress?.(job);
    if (job.status === "completed" || job.status === "failed") return job;
    await new Promise((resolve) => setTimeout(resolve, 2500));
  }
  throw new ApiError("timeout", "Note processing timed out.", 0);
}

// ---------------------------------------------------------------------------
// Public knowledge (§11.2) — recommendations, never "Alfred remembers this"
// ---------------------------------------------------------------------------

export function indexPublic(url: string) {
  return call<{ item: PublicCandidate; deduped: boolean }>("/api/public-knowledge/index", {
    method: "POST",
    body: { url },
  });
}

export function discoverPublic(limit = 5) {
  return call<{ kind: string; disclaimer: string; candidates: PublicCandidate[] }>(
    "/api/public-knowledge/discover",
    { method: "POST", body: { limit } }
  );
}

/** Saves a recommendation into private memory. Nothing leaves the desktop. */
export function linkPublic(publicItemId: string, note?: string) {
  return call<{ memory: Memory }>("/api/memory/link-public", {
    method: "POST",
    body: { publicItemId, note },
  }).then((result) => ({ memory: normalizeMemory(result.memory) }));
}

/** `confirm` is a literal true on the wire: publishing is never implicit (§11.5). */
export function publishPublic(memoryId: string) {
  return call<{ published: boolean; url?: string }>("/api/public-knowledge/publish", {
    method: "POST",
    body: { memoryId, confirm: true },
  });
}

// ---------------------------------------------------------------------------
// Settings (§12.4)
// ---------------------------------------------------------------------------

/** GET /api/briefing — full Daily Brief (weather, agenda, markets, …). */
export function getBriefing(opts?: { refresh?: boolean; launches?: boolean }) {
  return call<BriefingPayload>("/api/briefing", {
    query: {
      refresh: opts?.refresh ? "1" : undefined,
      launches: opts?.launches ? "1" : undefined,
    },
  });
}

export function getBriefingPrefs() {
  return call<{ prefs: BriefingPrefs; catalog: BriefingPrefsCatalog }>("/api/briefing/prefs");
}

export function putBriefingPrefs(patch: Partial<BriefingPrefs>) {
  return call<{ prefs: BriefingPrefs; saved: boolean }>("/api/briefing/prefs", {
    method: "PUT",
    body: patch,
  });
}

export function getAgendaBoard(opts?: { view?: "today" | "week"; date?: string }) {
  return call<AgendaBoard>("/api/agenda/board", {
    query: {
      view: opts?.view ?? "today",
      date: opts?.date,
    },
  });
}

export function listAgendaCalendars() {
  return call<{
    calendars: Array<{
      id: string;
      title: string;
      sourceTitle: string;
      access: "none" | "read" | "write";
      color?: string;
    }>;
  }>("/api/agenda/calendars");
}

export function createAgendaEvent(input: {
  calendarId: string;
  title: string;
  start: string;
  end: string;
  date: string;
}) {
  return call<{ ok: boolean; event: AgendaCalendarEvent }>("/api/agenda/event", {
    method: "POST",
    body: input,
  });
}

export function updateAgendaEvent(
  id: string,
  input: { title: string; start: string; end: string; anchor: string; calendarId?: string }
) {
  return call<{ ok: boolean; event: AgendaCalendarEvent }>(
    `/api/agenda/event/${encodeURIComponent(id)}`,
    { method: "PATCH", body: input }
  );
}

export function deleteAgendaEvent(id: string) {
  return call<{ ok: boolean }>(`/api/agenda/event/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function getAgendaBlocks(date?: string) {
  return call<{
    date: string;
    blocks: AgendaTimeBlock[];
    temporarilyDisabled?: boolean;
  }>("/api/agenda/blocks", {
    query: { date },
  });
}

/** Pause or resume nesting Agenda events into time blocks without editing the block list. */
export function setAgendaBlocksTemporarilyDisabled(temporarilyDisabled: boolean) {
  return call<{
    ok: boolean;
    blocks: AgendaTimeBlock[];
    temporarilyDisabled: boolean;
  }>("/api/agenda/blocks", {
    method: "PUT",
    body: { temporarilyDisabled },
  });
}

export function listOpenAppleReminders() {
  return call<{ reminders: OpenAppleReminder[]; error?: string }>("/api/agenda/open-reminders");
}

export function placeReminderInBlock(input: {
  reminderId: string;
  blockId: string;
  durationMinutes: number;
  date?: string;
  choice?: "overlap" | "next";
}) {
  return call<{
    ok: boolean;
    event?: AgendaCalendarEvent;
    date?: string;
    start?: string;
    end?: string;
    label?: string;
    choice?: string;
    message?: string;
    next?: { date: string; start: string; end: string; label: string } | null;
    error?: string;
  }>("/api/agenda/place", { method: "POST", body: input });
}

export function getFitnessDayPlan() {
  return call<{ plan: FitnessDayPlan | null }>("/api/fitness/day-plan");
}

export function getMedicineSchedule() {
  return call<MedicineSchedule>("/api/medicine/schedule");
}

export function medicineImageUrl(imageId: string): string | null {
  return assetUrl(`/api/medicine/images/${encodeURIComponent(imageId)}`);
}

export function analyzeMedicine(input: {
  plan: string;
  files: { uri: string; name: string; mimeType: string }[];
}) {
  const form = new FormData();
  if (input.plan.trim()) form.append("plan", input.plan.trim());
  for (const file of input.files) {
    form.append(
      "images",
      { uri: file.uri, name: file.name, type: file.mimeType } as unknown as Blob
    );
  }
  return call<MedicineSchedule>("/api/medicine/analyze", { method: "POST", form });
}

export function logMedicine(input: {
  mode: MedicineLogMode;
  period?: MedicinePeriod;
  ids?: string[];
  names?: string[];
}) {
  return call<{ speech: string; dayKey: string; items: MedicineItem[] }>("/api/medicine/log", {
    method: "POST",
    body: input,
  });
}

export function patchMedicineItem(
  id: string,
  patch: Partial<{
    name: string;
    quantity: string;
    instruction: string;
    period: MedicinePeriod;
    days: "daily" | number[];
  }>
) {
  return call<MedicineSchedule>(`/api/medicine/items/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: patch,
  });
}

export function deleteMedicineItem(id: string) {
  return call<MedicineSchedule>(`/api/medicine/items/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function getFitnessFocus() {
  return call<{ card: Record<string, unknown> | null; updatedAt?: string }>("/api/fitness/focus");
}

export function updateGraphNode(
  id: string,
  patch: {
    name?: string;
    text?: string;
    summary?: string;
    email?: string | null;
    telephone?: string | null;
    birthDate?: string | null;
  }
) {
  return call<MemoryGraphNodeDetail>("/api/memory/graph/node/update", {
    method: "POST",
    body: { id, ...patch },
  });
}

export function setTalkFocusFromGraph(id: string) {
  return call<{ ok: boolean; did: string; name: string; type: string }>("/api/memory/graph/talk", {
    method: "POST",
    body: { id },
  });
}

export function listConversations() {
  return call<{ conversations: ConversationSummary[]; activeId: string | null }>(
    "/api/conversations"
  );
}

export function getConversation(id: string) {
  return call<{ conversation: ConversationRecord }>(
    `/api/conversations/${encodeURIComponent(id)}`
  );
}

export function setActiveConversation(id: string) {
  return call<{ conversation: ConversationRecord }>("/api/conversations/active", {
    method: "PUT",
    body: { id },
  });
}

export function prepareNewConversation() {
  return call<{ ok: boolean }>("/api/conversations/new", { method: "POST" });
}

export function getSettings() {
  return call<{ settings: DesktopSettings }>("/api/settings");
}

export function patchSettings(patch: {
  privacyMode?: DesktopSettings["privacyMode"];
  voiceMode?: DesktopSettings["voiceMode"];
  modelMode?: "cloud" | "local";
}) {
  return call<{ settings: DesktopSettings }>("/api/settings", { method: "PATCH", body: patch });
}

export function requestNvcLiveHelp(text: string) {
  return call<{ text: string; audioBase64?: string }>("/api/nvc/live-help", {
    method: "POST",
    body: { text },
  });
}

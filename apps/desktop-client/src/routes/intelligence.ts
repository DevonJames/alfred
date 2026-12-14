/**
 * Intelligence Box — workstation status, model lifecycle, and the local-only switch.
 * The page is served like the other desktop screens. The daemon authenticates
 * with the workstation token, whether it dialed in or Alfred reached it directly.
 */
import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CHAT_MODELS, localChatModel } from "@alfred/contracts";
import { isLocalOnly } from "@alfred/core";
import { loadDesktopSettings, saveDesktopSettings, type ModelMode } from "../lib/desktop-settings.js";
import { sidecarPort } from "../lib/sidecar-mode.js";
import { loadIdentity } from "../lib/identity-store.js";
import { callDaemon, daemonHealth, daemonModels, daemonStats, isRunningChatLlm, openDaemonStream, type RemoteModel } from "../lib/intelligence/client.js";
import { publishInferenceConfig } from "../lib/intelligence/publish.js";
import {
  attachWorkstation,
  completeCommand,
  listWorkstationSessions,
  takeCommand,
} from "../lib/intelligence/sessions.js";
import { ensureWorkstationToken, loadIntelligenceStore, saveIntelligenceStore } from "../lib/intelligence/store.js";

const uiDir = resolve(dirname(fileURLToPath(import.meta.url)), "../ui");

export const intelligenceRouter = new Hono();

function sameToken(presented: string, expected: string): boolean {
  const left = Buffer.from(presented);
  const right = Buffer.from(expected);
  if (!expected || left.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function nextPort(models: RemoteModel[]): number {
  const used = new Set(models.map((model) => model.port).filter((port): port is number => !!port));
  let port = 8090;
  while (used.has(port)) port += 1;
  return port;
}

intelligenceRouter.get("/", async (c) => {
  const html = await readFile(resolve(uiDir, "intelligence.html"), "utf8");
  return c.html(html);
});

intelligenceRouter.get("/api/state", async (c) => {
  const settings = await loadDesktopSettings();
  const store = await ensureWorkstationToken();
  const identity = await loadIdentity();
  const health = await daemonHealth();
  const session = listWorkstationSessions().sort((a, b) => b.lastSeen - a.lastSeen)[0] ?? null;
  let models: RemoteModel[] = [];
  let stats = null;
  let jobs: unknown[] = [];
  if (health.online) {
    try {
      models = await daemonModels();
      stats = await daemonStats();
      const jobResult = await callDaemon("GET", "/v1/jobs", undefined, 3_000);
      const body = jobResult.body as { jobs?: unknown[] };
      jobs = Array.isArray(body.jobs) ? body.jobs : [];
    } catch {
      /* health passed and a later call failed; the page shows what it has */
    }
  }
  return c.json({
    modelMode: settings.modelMode,
    privacyMode: settings.privacyMode,
    forcedByPrivacy: settings.privacyMode === "local_only",
    localOnly: settings.privacyMode === "local_only" || settings.modelMode === "local",
    preferredModelId: store.preferredModelId,
    workstation: {
      token: store.workstationToken,
      directUrl: store.directUrl,
      online: health.online,
      via: health.via ?? (session ? "session" : "offline"),
      hostname: health.hostname || session?.hostname || "",
      version: health.version || session?.version || "",
      listenUrls: session?.listenUrls ?? [],
      error: health.error,
    },
    desktopUrl: `http://127.0.0.1:${sidecarPort()}`,
    claim: identity
      ? { serverId: identity.desktopClientId, claimSecret: identity.claimSecret }
      : { serverId: "", claimSecret: "" },
    stats,
    models,
    jobs,
  });
});

intelligenceRouter.get("/api/chat-models", async (c) => {
  const localOnly = isLocalOnly();
  let local: ReturnType<typeof localChatModel>[] = [];
  try {
    const models = await daemonModels();
    local = models.filter(isRunningChatLlm).map((model) => {
      const option = localChatModel(model.id, model.contextSize || 32_768);
      const label = model.name && model.name !== model.id ? model.name : model.id;
      return { ...option, label };
    });
  } catch {
    local = [];
  }
  return c.json({
    localOnly,
    models: localOnly ? local : [...CHAT_MODELS, ...local],
  });
});

intelligenceRouter.post("/api/mode", async (c) => {
  let body: { modelMode?: string } = {};
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const modelMode = body.modelMode as ModelMode;
  if (modelMode !== "cloud" && modelMode !== "local") return c.json({ error: "Invalid modelMode" }, 400);
  const current = await loadDesktopSettings();
  await saveDesktopSettings({ ...current, modelMode });
  await publishInferenceConfig();
  return c.json({ modelMode, localOnly: current.privacyMode === "local_only" || modelMode === "local" });
});

intelligenceRouter.post("/api/direct", async (c) => {
  let body: { directUrl?: string } = {};
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const current = await loadIntelligenceStore();
  const saved = await saveIntelligenceStore({ ...current, directUrl: String(body.directUrl || "") });
  return c.json({ directUrl: saved.directUrl });
});

intelligenceRouter.post("/api/prefer", async (c) => {
  let body: { modelId?: string } = {};
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const current = await loadIntelligenceStore();
  const saved = await saveIntelligenceStore({ ...current, preferredModelId: String(body.modelId || "") });
  await publishInferenceConfig();
  return c.json({ preferredModelId: saved.preferredModelId });
});

intelligenceRouter.post("/api/token/rotate", async (c) => {
  const { randomBytes } = await import("node:crypto");
  const current = await loadIntelligenceStore();
  const saved = await saveIntelligenceStore({ ...current, workstationToken: randomBytes(24).toString("hex") });
  return c.json({ token: saved.workstationToken });
});

intelligenceRouter.post("/api/attach", async (c) => {
  let body: { token?: string; hostname?: string; listenUrls?: unknown; version?: string } = {};
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const store = await ensureWorkstationToken();
  if (!sameToken(String(body.token || ""), store.workstationToken)) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  const listenUrls = Array.isArray(body.listenUrls) ? body.listenUrls.map((url) => String(url)) : [];
  const session = attachWorkstation({
    hostname: String(body.hostname || ""),
    listenUrls,
    version: String(body.version || ""),
  });
  await publishInferenceConfig().catch(() => undefined);
  return c.json({ sessionId: session.id });
});

intelligenceRouter.post("/api/wait", async (c) => {
  let body: { token?: string; sessionId?: string } = {};
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const store = await loadIntelligenceStore();
  if (!sameToken(String(body.token || ""), store.workstationToken)) return c.json({ error: "Unauthorized" }, 401);
  try {
    const command = await takeCommand(String(body.sessionId || ""), 20_000);
    return c.json({ command });
  } catch {
    return c.json({ error: "Unknown session" }, 404);
  }
});

intelligenceRouter.post("/api/result", async (c) => {
  let body: { token?: string; sessionId?: string; id?: string; status?: number; body?: unknown } = {};
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const store = await loadIntelligenceStore();
  if (!sameToken(String(body.token || ""), store.workstationToken)) return c.json({ error: "Unauthorized" }, 401);
  const ok = completeCommand(String(body.sessionId || ""), String(body.id || ""), {
    status: Number(body.status || 500),
    body: body.body ?? {},
  });
  if (!ok) return c.json({ error: "Unknown command" }, 404);
  return c.json({ ok: true });
});

async function proxyJson(method: string, path: string, body: Record<string, unknown> | undefined, timeoutMs = 20_000) {
  try {
    return await callDaemon(method, path, body, timeoutMs);
  } catch (err) {
    return { status: 503, body: { error: err instanceof Error ? err.message : String(err) }, via: "session" as const };
  }
}

intelligenceRouter.post("/api/models/install-mac", async (c) => {
  const result = await proxyJson("POST", "/v1/models/install-mac", {}, 30_000);
  const body = result.body as { started?: Array<{ role?: string; repo?: string; ok?: boolean }> };
  const fast = body.started?.find((item) => item.role === "fast" && item.ok);
  if (fast?.repo) {
    const store = await loadIntelligenceStore();
    if (!store.preferredModelId) {
      await saveIntelligenceStore({ ...store, preferredModelId: fast.repo });
      await publishInferenceConfig().catch(() => undefined);
    }
  }
  return c.json(result.body, result.status as 200);
});

intelligenceRouter.post("/api/models/install", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const result = await proxyJson("POST", "/v1/models/install", body, 15_000);
  return c.json(result.body, result.status as 200);
});

intelligenceRouter.post("/api/models/evaluate", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const result = await proxyJson("POST", "/v1/models/evaluate", body, 15_000);
  return c.json(result.body, result.status as 200);
});

intelligenceRouter.post("/api/models/start", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  let models: RemoteModel[] = [];
  try {
    models = await daemonModels();
  } catch {
    models = [];
  }
  const result = await proxyJson(
    "POST",
    "/v1/models/start",
    { ...body, port: Number(body.port || nextPort(models)) },
    20_000,
  );
  await publishInferenceConfig().catch(() => undefined);
  return c.json(result.body, result.status as 200);
});

intelligenceRouter.post("/api/models/stop", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const result = await proxyJson("POST", "/v1/models/stop", body);
  await publishInferenceConfig().catch(() => undefined);
  return c.json(result.body, result.status as 200);
});

intelligenceRouter.post("/api/models/delete", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const result = await proxyJson("POST", "/v1/models/delete", body);
  return c.json(result.body, result.status as 200);
});

intelligenceRouter.post("/v1/chat/completions", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const streamed = await openDaemonStream("/v1/chat/completions", body);
  if (streamed) {
    return new Response(streamed.body, {
      status: streamed.status,
      headers: { "content-type": streamed.headers.get("content-type") || "application/json", "cache-control": "no-store" },
    });
  }
  const result = await proxyJson("POST", "/v1/chat/completions", { ...body, stream: false }, 600_000);
  return c.json(result.body, result.status as 200);
});

intelligenceRouter.post("/v1/embeddings", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const streamed = await openDaemonStream("/v1/embeddings", body);
  if (streamed) {
    return new Response(streamed.body, {
      status: streamed.status,
      headers: { "content-type": streamed.headers.get("content-type") || "application/json" },
    });
  }
  const result = await proxyJson("POST", "/v1/embeddings", body, 60_000);
  return c.json(result.body, result.status as 200);
});

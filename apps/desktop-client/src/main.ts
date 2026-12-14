/**
 * Alfred desktop client — local HTTP host + alfrd.net cloud-connect / relay.
 *
 * Usage:
 *   1. Set ALFRD_CLOUD_URL / ALFRD_RELAY_URL in repo-root .env (defaults to api.alfrd.net)
 *   2. pnpm desktop
 *   3. Open http://127.0.0.1:3000/ for the app shell (Talk, graph, ingest, claim)
 *   4. Open http://127.0.0.1:3000/connect/claim for QR + claim secret
 *   5. Claim from alfrd.net account; mobile client discovers LAN → WAN → relay
 *   6. Pair device (PIN), then call /api/session/token and /api/memory/*
 *   7. For voice: also run `pnpm voice` so alfred-agent joins LiveKit
 */
import type { Server as HttpServer } from "node:http";
import { serve } from "@hono/node-server";
import { config as loadEnv } from "dotenv";
import { Hono } from "hono";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startCloudConnect, stopCloudConnect } from "./lib/cloud-connect.js";
import { endLiveConversation } from "./lib/livekit-session-end.js";
import { bindSpeechEngineServer, closeSpeechEngine, isSpeechEngineStack } from "./lib/speech-engine.js";
import { loadVoiceChoice } from "./lib/voice-choice.js";
import { startMessageWatcher } from "./lib/message-commitments.js";
import { applyBrowserChannelFromSettings } from "./lib/x-session.js";
import { startXIngestScheduler } from "./lib/x-ingest-schedule.js";
import { demoCompanion } from "./lib/demo-companion.js";
import { sidecarHostname, sidecarPort, isSidecarMode } from "./lib/sidecar-mode.js";
import { sidecarRuntimeReady, warmupSidecarMemory } from "./lib/text-session.js";
import { apiAgendaRouter } from "./routes/api-agenda.js";
import { apiMemoryRouter } from "./routes/api-memory.js";
import { briefingRouter } from "./routes/briefing.js";
import { briefingUiRouter } from "./routes/briefing-ui.js";
import { agendaUiRouter } from "./routes/agenda-ui.js";
import { gatewayUiRouter } from "./routes/gateway-ui.js";
import { remindersUiRouter } from "./routes/reminders-ui.js";
import { connectRouter } from "./routes/connect.js";
import { conversationRouter } from "./routes/conversation.js";
import { conversationsRouter } from "./routes/conversations.js";
import { financeRouter } from "./routes/finance.js";
import { fitnessRouter } from "./routes/fitness.js";
import { apiMedicineRouter } from "./routes/api-medicine.js";
import { loadNoteJobs } from "./lib/notes/jobs.js";
import { resumeInterruptedNoteJobs } from "./lib/notes/service.js";
import { resolveFfmpeg, resolveFfprobe } from "./lib/notes/audio-chunks.js";
import { pruneStaleNoteUploads, resumeAssemblingNoteUploads } from "./lib/notes/uploads.js";
import { apiNotesRouter } from "./routes/api-notes.js";
import { apiV1NotesRouter } from "./routes/api-v1-notes.js";
import { memoryRouter } from "./routes/memory.js";
import { notesUiRouter } from "./routes/notes-ui.js";
import { pairRouter } from "./routes/pair.js";
import { publicKnowledgeRouter } from "./routes/public-knowledge.js";
import { publicCollectionsRouter } from "./routes/public-collections.js";
import { sessionRouter } from "./routes/session.js";
import { settingsRouter } from "./routes/settings.js";
import { setupRouter } from "./routes/setup-ui.js";
import { exchangeFriendCode, loadFriendCode, resolveFriendBroker } from "./lib/friend-session.js";
import { startManagedVoice, stopManagedVoice } from "./lib/managed-voice.js";
import { applyStoredUserName, setupComplete } from "./lib/persona-setup.js";
import { demoRouter } from "./routes/demo.js";
import { tokenRouter } from "./routes/token.js";
import { nvcLiveRouter } from "./routes/nvc-live.js";
import { intelligenceRouter } from "./routes/intelligence.js";
import { interfaceSettingsRouter } from "./routes/interface-settings.js";
import { memorySettingsRouter } from "./routes/memory-settings.js";
import { voiceSettingsRouter } from "./routes/voice-settings.js";
import { installCloudModelGuard } from "@alfred/provider-local";
import { publishInferenceConfig } from "./lib/intelligence/publish.js";
import { voiceRouter } from "./routes/voice.js";
import { vectorExplorerRouter } from "./routes/vector-explorer.js";

// Load repo-root .env when started from apps/desktop-client.
loadEnv({ path: resolve(process.cwd(), "../../.env") });
loadEnv();
installCloudModelGuard();

const port = sidecarPort();
const hostname = sidecarHostname();
const sidecar = isSidecarMode();
const uiDir = resolve(dirname(fileURLToPath(import.meta.url)), "ui");

const app = new Hono();

const statusPayload = {
  service: "alfred-desktop-client",
  status: "ok",
  ui: "/",
  voice: "/voice/",
  connect: "/connect/info",
  claim: "/connect/claim",
  claimQr: "/connect/claim.png",
  health: "/connect/health",
  pair: "/pair/request",
  sessionToken: "/api/session/token",
  conversationTurn: "/api/conversation/turn",
  conversations: "/api/conversations",
  memoryApi: "/api/memory",
  memoryIngest: "/memory/ingest",
  memoryGraph: "/memory/graph",
  briefing: "/api/briefing",
  fitnessPlan: "/api/fitness/day-plan",
  fitnessFocus: "/api/fitness/focus",
  financePlan: "/api/finance/day-plan",
  financeFocus: "/api/finance/focus",
  medicineSchedule: "/api/medicine/schedule",
  briefingPrefs: "/briefing",
  notes: "/notes",
  gateway: "/gateway",
  agenda: "/agenda",
  notesApi: "/api/notes",
  memoryDue: "/api/memory/due",
  token: "/api/token",
} as const;

app.get("/", async (c) => {
  if (!(await setupComplete())) return c.redirect("/setup");
  const html = await readFile(resolve(uiDir, "home.html"), "utf8");
  return c.html(html);
});

app.get("/alfred-base.js", async (c) => {
  const js = await readFile(resolve(uiDir, "alfred-base.js"), "utf8");
  return c.body(js, 200, {
    "Content-Type": "application/javascript; charset=utf-8",
    "Cache-Control": "no-store",
  });
});

app.get("/shell.js", async (c) => {
  const js = await readFile(resolve(uiDir, "shell.js"), "utf8");
  return c.body(js, 200, {
    "Content-Type": "application/javascript; charset=utf-8",
    "Cache-Control": "no-store",
  });
});

app.get("/embed-bridge.js", async (c) => {
  const js = await readFile(resolve(uiDir, "embed-bridge.js"), "utf8");
  return c.body(js, 200, {
    "Content-Type": "application/javascript; charset=utf-8",
    "Cache-Control": "no-store",
  });
});

app.get("/status", (c) =>
  c.json({
    ...statusPayload,
    sidecar,
    service: sidecar ? "alfred-conversation-sidecar" : statusPayload.service,
  }),
);

app.get("/health", async (c) => {
  const runtime = sidecarRuntimeReady();
  let memory: { ok: boolean; path?: string; error?: string } = { ok: false };
  try {
    const warmed = await warmupSidecarMemory();
    memory = { ok: warmed.ok, path: warmed.path };
  } catch (err) {
    memory = { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const ready = memory.ok;
  return c.json(
    {
      status: ready ? "ok" : "degraded",
      sidecar,
      openaiConfigured: runtime.openai,
      sessions: runtime.sessions,
      memory,
      timestamp: new Date().toISOString(),
    },
    ready ? 200 : 503,
  );
});

app.route("/setup", setupRouter);
app.route("/connect", connectRouter);
app.route("/pair", pairRouter);

// Legacy local voice UI token (unauthenticated). iOS uses /api/session/token.
// Demo mode requires x-demo-secret on GET /api/token.
app.route("/api", tokenRouter);
app.route("/api/demo", demoRouter);
app.route("/api/nvc", nvcLiveRouter);

app.route("/api/session", sessionRouter);
app.route("/api/conversation", conversationRouter);
app.route("/api/conversations", conversationsRouter);
app.route("/api/memory", apiMemoryRouter);
app.route("/api/notes", apiNotesRouter);
app.route("/api/v1/notes", apiV1NotesRouter);
app.route("/api/settings", settingsRouter);
app.route("/api/public-knowledge", publicKnowledgeRouter);
app.route("/api/agenda", apiAgendaRouter);
app.route("/api/fitness", fitnessRouter);
app.route("/api/finance", financeRouter);
app.route("/api/medicine", apiMedicineRouter);
app.route("/api", briefingRouter);

// Local Daily Brief preferences UI (public, like ingest/claim).
app.route("/briefing", briefingUiRouter);
app.route("/gateway", gatewayUiRouter);
app.route("/agenda", agendaUiRouter);
app.route("/reminders", remindersUiRouter);
app.route("/notes", notesUiRouter);
app.route("/settings/voice", voiceSettingsRouter);
app.route("/settings/interface", interfaceSettingsRouter);
app.route("/settings/memory", memorySettingsRouter);
app.route("/intelligence", intelligenceRouter);

// Local browser UIs (ingest/graph) stay public; iOS uses authenticated /api/memory.
app.route("/memory", memoryRouter);
app.route("/public", publicCollectionsRouter);

// Session-only embedding demo (not written to the memory corpus).
app.route("/vector-explorer", vectorExplorerRouter);

// Voice SPA assets stay public; token mint for SPA is /api/token above.
app.route("/voice", voiceRouter);

const LONG_REQUEST_MS = 3 * 60 * 60 * 1000;

const server = serve({ fetch: app.fetch, port, hostname }, (info) => {
  const host = hostname === "0.0.0.0" ? "127.0.0.1" : hostname;
  if (sidecar) {
    console.log(`ALFRED conversation sidecar listening on http://${host}:${info.port}`);
    console.log(`  Health:         GET  http://${host}:${info.port}/health`);
    console.log(`  Conversation:   POST http://${host}:${info.port}/api/conversation/turn`);
    console.log(`  Memory cards:   GET  http://${host}:${info.port}/api/memory/cards`);
    console.log("  Cloud connect:  disabled (sidecar mode)");
    return;
  }
  console.log(`ALFRED desktop client listening on http://127.0.0.1:${info.port}`);
  void bootManagedVoice();
  console.log(`  UI hub:        http://127.0.0.1:${info.port}/`);
  console.log(`  Claim QR:      http://127.0.0.1:${info.port}/connect/claim`);
  console.log(`  Pair:          POST http://127.0.0.1:${info.port}/pair/request`);
  console.log(`  Session token: http://127.0.0.1:${info.port}/api/session/token`);
  console.log(`  Memory API:    http://127.0.0.1:${info.port}/api/memory`);
  console.log(`  Voice uplink:  http://127.0.0.1:${info.port}/voice/`);
  console.log(`  Memory ingest: http://127.0.0.1:${info.port}/memory/ingest`);
  console.log(`  Memory graph:  http://127.0.0.1:${info.port}/memory/graph`);
  console.log(`  Graph (beta):  http://127.0.0.1:${info.port}/memory/graph-beta`);
  console.log(`  Public graph:  http://127.0.0.1:${info.port}/public/@${process.env.ALFRED_PUBLIC_HANDLE?.replace(/^@+/, "") || "devon"}`);
  console.log(`  Vector explorer: http://127.0.0.1:${info.port}/vector-explorer`);
  console.log(`  Briefing:      http://127.0.0.1:${info.port}/api/briefing`);
  console.log(`  Brief prefs:   http://127.0.0.1:${info.port}/briefing`);
  console.log(`  Notes:         http://127.0.0.1:${info.port}/notes`);
  console.log(`  Intelligence:  http://127.0.0.1:${info.port}/intelligence`);
  void publishInferenceConfig().catch((err) => {
    console.warn("[inference] could not publish model mode:", err);
  });
  console.log(`  Gateway:       http://127.0.0.1:${info.port}/gateway`);
  console.log(`  Agenda:        http://127.0.0.1:${info.port}/agenda`);
  console.log(`  Reminders:     http://127.0.0.1:${info.port}/reminders`);
  console.log(`  Cloud: ${process.env.ALFRD_CLOUD_URL ?? "https://api.alfrd.net"}`);
  console.log(`  Relay: ${process.env.ALFRD_RELAY_URL ?? "wss://api.alfrd.net"}`);
  console.log(`  Name:  ${process.env.DESKTOP_CLIENT_NAME ?? "Alfred"}`);
  console.log(
    isSpeechEngineStack()
      ? "  Voice: ElevenLabs Speech Engine (VOICE=live2) — open /voice/"
      : "  Voice agent: run `pnpm voice` or `pnpm voice:live` separately for Talk audio",
  );
  void endLiveConversation().catch((err) => {
    console.warn("[livekit] leftover room sweep failed:", err);
  });
});

bindSpeechEngineServer(server as HttpServer);
void loadVoiceChoice().catch((err) => {
  console.warn("[voice] could not load voice settings:", err);
});

if ("requestTimeout" in server) {
  server.requestTimeout = LONG_REQUEST_MS;
  server.timeout = LONG_REQUEST_MS;
  server.headersTimeout = LONG_REQUEST_MS;
}

server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") {
    console.error(
      `Port ${port} is already in use. Stop the other process or set PORT=… (e.g. PORT=3010 pnpm desktop).`,
    );
    process.exit(1);
  }
  console.error(err);
  process.exit(1);
});

// Match alfred-home: register after a short delay so the HTTP listener is ready.
if (!sidecar) {
  setTimeout(() => {
    startCloudConnect(port).catch((err) => {
      console.error("[CloudConnect] Startup failed:", err);
    });
  }, 3_000);
} else if (process.env.ALFRD_CLOUD_DISABLED !== "true") {
  process.env.ALFRD_CLOUD_DISABLED = "true";
  console.log("[CloudConnect] Forced off in ALFRED_SIDECAR_MODE");
}

void applyBrowserChannelFromSettings().catch((err) => {
  console.warn("[browser] could not load ingest browser setting:", err);
});
const stopXIngest = demoCompanion() ? () => undefined : startXIngestScheduler();
if (!demoCompanion()) startMessageWatcher();
void loadNoteJobs()
  .then(() => resumeInterruptedNoteJobs())
  .catch((err) => console.error("[notes] resume failed:", err));
void pruneStaleNoteUploads();
void resumeAssemblingNoteUploads();
void warnNotesRuntime();

async function warnNotesRuntime(): Promise<void> {
  const ffmpeg = await resolveFfmpeg();
  const ffprobe = await resolveFfprobe();
  if (ffmpeg) console.log(`[notes] ffmpeg: ${ffmpeg}`);
  else {
    console.warn(
      "[notes] ffmpeg not found. Long recordings will fail OpenAI's 25 MB limit. Install with `brew install ffmpeg`.",
    );
  }
  if (!ffprobe) console.warn("[notes] ffprobe not found. Duration probes will be skipped.");
  if (!process.env.VOICE_STT_URL && !process.env.OPENAI_API_KEY) {
    console.warn("[notes] No VOICE_STT_URL or OPENAI_API_KEY — transcription will fail.");
  }
  if (!process.env.GROK_API_KEY && !process.env.XAI_API_KEY && !process.env.OPENAI_API_KEY) {
    console.warn("[notes] No GROK_API_KEY / XAI_API_KEY / OPENAI_API_KEY — summaries will be empty.");
  }
}

async function bootManagedVoice(): Promise<void> {
  if (process.env.ALFRED_MANAGED_VOICE !== "1") return;
  await applyStoredUserName();
  if (!(await setupComplete())) {
    console.log("  Setup: open http://127.0.0.1:" + port + "/setup");
    return;
  }
  if (!(await resolveFriendBroker())) {
    process.env.ALFRED_VOICE_STACK = process.env.ALFRED_VOICE_STACK || "live";
    startManagedVoice();
    return;
  }
  const code = await loadFriendCode();
  if (!code) {
    console.log("  Friend code missing. Finish setup before Talk.");
    return;
  }
  try {
    await exchangeFriendCode(code);
    startManagedVoice();
  } catch (err) {
    console.error("[friend] model access was not granted:", err instanceof Error ? err.message : err);
  }
}

function shutdown(signal: string) {
  console.log(`\nShutting down (${signal})…`);
  stopManagedVoice();
  stopXIngest();
  stopCloudConnect();
  void closeSpeechEngine();
  server.close(() => {
    process.exit(0);
  });
  // Force exit if close hangs
  setTimeout(() => process.exit(0), 2_000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

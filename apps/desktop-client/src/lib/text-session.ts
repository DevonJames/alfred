/**
 * Multi-session text SessionOrchestrator for /api/conversation/*.
 * Sidecar mode keys sessions by householdId + targetAgentId and uses OIP memory.
 */

import {
  AgentRouter,
  createAlfredHomeHarness,
  createCalendarGatewayHarness,
  createClaudeStub,
  createCodexStub,
  createDocsIngestHarness,
  createHermesStub,
  createOpenClawHarness,
  createXIngestHarness,
} from "@alfred/agents";
import { createBriefingController, createBriefingModuleFromAsk, lookupCurrentTime, lookupEarthquakes, lookupExchangeRate, lookupHackerNews, lookupLiveCryptoPrice, lookupLiveMetalsPrice, lookupLiveNewsHeadlines, lookupLiveWeatherForecast, lookupNaturalEvents, lookupSpaceWeather, lookupWeatherAlerts, summarizeNewsArticle, type GreetingLlm, type NewsHeadline } from "@alfred/briefing";
import { createPlaywrightCaptureAdapter } from "@alfred/browser";
import type { AgentDelegationResult, PipelineConfiguration, TaskCategory, UserConfiguration } from "@alfred/contracts";
import { SessionOrchestrator, SystemClock } from "@alfred/core";
import { createElgatoLightsController } from "@alfred/elgato";
import {
  composeNotesCaptureAdapter,
  ensurePersonaFiles,
  loadPersonaContext,
  MemoryController,
  OIP_LOCAL_MEMORY_PROVIDER_ID,
  writeConversationalMemory,
} from "@alfred/memory";
import { createInMemoryPersistence } from "@alfred/persistence";
import { demoCompanion, demoSystemInstructions } from "./demo-companion.js";
import {
  FakeLLMProvider,
  FakeSTTProvider,
  FakeTTSProvider,
  ProviderRegistry,
} from "@alfred/providers";
import { isLocalOnly, orderedCloudLlmSlots } from "@alfred/core";
import { LOCAL_LLAMA_PROVIDER_ID, LocalLlamaLLMProvider } from "@alfred/provider-local";
import { OpenAiResponsesLLMProvider } from "@alfred/provider-openai";
import { VeniceLLMProvider, veniceApiKey } from "@alfred/provider-venice";
import { resolveGrokApiKey, XaiGrokLLMProvider } from "@alfred/provider-xai";
import { loadDesktopSettings } from "./desktop-settings.js";
import { oipForProfile, personaDirForProfile } from "./oip-memory.js";
import { createAppleReminderPort } from "./reminder-port.js";
import { agendaBriefingEvents } from "./agenda-briefing.js";
import { loadTaskReminders } from "./message-commitments.js";

export type SessionKeyParts = {
  householdId?: string;
  targetAgentId?: string;
  sessionKey?: string;
};

type TextRuntime = {
  session: SessionOrchestrator;
  agents: AgentRouter;
  startedAt: string;
  homeContext: { householdId?: string; deviceToken?: string };
};

const runtimes = new Map<string, TextRuntime>();

export function conversationSessionKey(parts: SessionKeyParts): string {
  if (parts.sessionKey?.trim()) return parts.sessionKey.trim();
  const household = parts.householdId?.trim() || process.env.ALFRED_PROFILE_ID || "profile.default";
  const agent = parts.targetAgentId?.trim() || "default";
  return `${household}:${agent}`;
}

function failoverSettings() {
  return {
    connectionTimeoutMs: 5_000,
    firstTokenTimeoutMs: 15_000,
    totalRequestTimeoutMs: 60_000,
    consecutiveFailureThreshold: 2,
    cooldownMs: 10_000,
    retryPrimaryIntervalMs: 60_000,
    manualPin: false,
  };
}

const recentNewsBySession = new Map<string, NewsHeadline[]>();

/** Speech Engine speaks headlines before the text brain. Keep that rundown for follow-ups. */
export function rememberSpokenNews(sessionKey: string, headlines: NewsHeadline[]): void {
  recentNewsBySession.set(sessionKey, headlines);
}

async function registeredLlm(
  registry: ProviderRegistry,
  ids: string[],
  messages: Parameters<GreetingLlm>[0],
): Promise<string> {
  for (const id of ids) {
    try {
      const llm = registry.getLlm(id);
      let text = "";
      let failed = false;
      for await (const chunk of llm.generateStream({
        messages,
        modelPreset: "conversational",
        reasoningEffort: "none",
      })) {
        if (chunk.type === "error") {
          failed = true;
          break;
        }
        if (chunk.type === "token" && chunk.text) text += chunk.text;
      }
      if (!failed && text.trim()) return text.trim();
    } catch {
      /* try the next model */
    }
  }
  return "";
}

async function buildRuntime(sessionKey: string, parts: SessionKeyParts): Promise<TextRuntime> {
  const clock = new SystemClock();
  const persistence = createInMemoryPersistence();
  const registry = new ProviderRegistry();
  const profileId = parts.householdId?.trim() || process.env.ALFRED_PROFILE_ID || "profile.default";
  const now = clock.nowIso();
  const homeContext: { householdId?: string; deviceToken?: string } = {
    householdId: parts.householdId?.trim() || profileId,
  };

  const openaiKey = process.env.OPENAI_API_KEY?.trim();
  const grokKey = resolveGrokApiKey();
  const veniceKey = veniceApiKey();
  const llmIds: string[] = [];
  const localOnly = isLocalOnly();
  const providerPrefs = await loadDesktopSettings();

  if (localOnly) {
    registry.registerLlm(new LocalLlamaLLMProvider());
    llmIds.push(LOCAL_LLAMA_PROVIDER_ID);
  } else {
    const slots = orderedCloudLlmSlots(
      { provider: providerPrefs.llmPrimaryProvider, model: providerPrefs.llmPrimaryModel },
      { provider: providerPrefs.llmSecondaryProvider, model: providerPrefs.llmSecondaryModel },
      { venice: veniceKey, openai: openaiKey, xai: grokKey },
    );
    for (const slot of slots) {
      if (slot.provider === "venice" && veniceKey) {
        registry.registerLlm(new VeniceLLMProvider({ apiKey: veniceKey, model: slot.model }));
      } else if (slot.provider === "openai" && openaiKey) {
        registry.registerLlm(
          new OpenAiResponsesLLMProvider({ apiKey: openaiKey, defaultModel: slot.model }),
        );
      } else if (slot.provider === "xai" && grokKey) {
        registry.registerLlm(new XaiGrokLLMProvider({ apiKey: grokKey, model: slot.model }));
      }
      llmIds.push(slot.providerId);
    }
    registry.registerLlm(new LocalLlamaLLMProvider());
    llmIds.push(LOCAL_LLAMA_PROVIDER_ID);
  }
  if (llmIds.length === 0) {
    const llmId = "llm.desktop.fake";
    llmIds.push(llmId);
    registry.registerLlm(
      new FakeLLMProvider(
        llmId,
        {
          reply: (user) =>
            `I heard: "${user}". (Desktop text path — set OPENAI_API_KEY or GROK_API_KEY for full replies.)`,
        },
        clock,
        "Desktop Fake LLM",
      ),
    );
  }

  registry.registerStt(new FakeSTTProvider("stt.desktop.fake", clock));
  registry.registerTts(new FakeTTSProvider("tts.desktop.fake", clock));

  const pipeline: PipelineConfiguration = {
    mode: "cascaded",
    allowCascadedFallback: false,
    sttPriority: {
      modality: "stt",
      orderedProviderIds: ["stt.desktop.fake"],
      settings: failoverSettings(),
    },
    llmPriority: {
      modality: "llm",
      orderedProviderIds: llmIds,
      settings: {
        ...failoverSettings(),
        consecutiveFailureThreshold: 1,
      },
    },
    ttsPriority: {
      modality: "tts",
      orderedProviderIds: ["tts.desktop.fake"],
      settings: failoverSettings(),
    },
  };

  const demo = demoCompanion();

  const config: UserConfiguration = {
    profile: {
      id: profileId,
      displayName: process.env.DESKTOP_CLIENT_NAME ?? "Alfred",
      activeMemoryProviderId: OIP_LOCAL_MEMORY_PROVIDER_ID,
      createdAt: now,
      updatedAt: now,
    },
    providerConfigs: [],
    pipeline,
    priorityLists: [],
    agentRouting: [
      { category: "household", orderedHarnessIds: ["harness.alfred-home"] },
      { category: "calendar", orderedHarnessIds: ["harness.openclaw-local"] },
      { category: "coding", orderedHarnessIds: ["harness.openclaw"] },
      { category: "email", orderedHarnessIds: ["harness.openclaw"] },
      { category: "computer_use", orderedHarnessIds: ["harness.alfred-home", "harness.x-ingest"] },
      { category: "research", orderedHarnessIds: ["harness.docs-ingest", "harness.x-ingest", "harness.openclaw"] },
      { category: "browser", orderedHarnessIds: ["harness.x-ingest", "harness.openclaw"] },
      { category: "general", orderedHarnessIds: ["harness.alfred-home", "harness.openclaw"] },
    ],
    systemInstructions: demo
      ? demoSystemInstructions(demo)
      : process.env.ALFRED_ARCHIVE_URL?.trim()
      ? "You are HYPATIA, the librarian of a local Alexandria archive. Name the records you use. Distinguish source documents from AI analysis. Never state a truth score or percentage. Keep spoken answers short."
      : "You are ALFRED, a helpful personal assistant. Be concise. Use retrieved memory when relevant. For calendars on this Mac, use delegate_task with category calendar and the user's own wording, including the clock time and calendar name. If a calendar question is answered, call delegate_task again instead of repeating the question. When they ask what is next on their agenda or schedule, always call delegate_task with category calendar — do not guess the first item of the day. For camera or approvals, use delegate_task with category household.",
  };

  const memory = new MemoryController(profileId, persistence.memorySettings);
  const oip = oipForProfile(profileId);
  memory.register(oip);
  await memory.initialize(OIP_LOCAL_MEMORY_PROVIDER_ID);

  const personaDir = personaDirForProfile(profileId);
  await ensurePersonaFiles(personaDir);
  const personaContext = await loadPersonaContext(personaDir);

  const agents = new AgentRouter();
  if (!demo) {
  agents.register(createAlfredHomeHarness({ getContext: () => homeContext }));
  agents.register(createCalendarGatewayHarness({ profileId }));
  agents.register(createDocsIngestHarness({ profileId }));
  agents.register(createOpenClawHarness());
  agents.register(createHermesStub());
  agents.register(createCodexStub());
  agents.register(createClaudeStub());
  agents.register(
    createXIngestHarness({
      profileId,
      capture: composeNotesCaptureAdapter(createPlaywrightCaptureAdapter()),
    }),
  );
  }
  agents.setRoutingRules(config.agentRouting);

  const briefing = createBriefingController({
    memory: oip,
    taskReminders: loadTaskReminders,
    agendaEvents: agendaBriefingEvents,
  });
  const lights = createElgatoLightsController();
  if (!demo) {
    void lights.refresh().catch((err) => {
      console.warn("[text-session] Elgato light discovery failed:", err);
    });
  }

  const session = new SessionOrchestrator({
    sessionId: `sess_${sessionKey.replace(/[^a-zA-Z0-9:_-]/g, "_")}`,
    profileId,
    config,
    persistence,
    providers: registry,
    memory,
    agents,
    clock,
    personaContext,
    speech: { chunkDurationMs: 0, charsPerChunk: 10_000 },
    ...(demo ? { toolsEnabled: false as const } : { conversational: {
      reminders: createAppleReminderPort(briefing),
      structuredMemory: {
        remember: (write) => writeConversationalMemory(oip, write),
      },
      weather: {
        getForecast: (opts) =>
          lookupLiveWeatherForecast({ location: opts?.location, days: opts?.days }),
      },
      news: {
        async getHeadlines() {
          const result = await lookupLiveNewsHeadlines();
          recentNewsBySession.set(sessionKey, result.headlines);
          return result;
        },
        rememberHeadlines(headlines) {
          recentNewsBySession.set(sessionKey, headlines);
        },
        async summarizeArticle(articleOpts) {
          const recent = articleOpts.recent?.length
            ? articleOpts.recent
            : recentNewsBySession.get(sessionKey) ?? [];
          return summarizeNewsArticle({
            ...articleOpts,
            recent,
          });
        },
      },
      markets: {
        getCryptoPrice: (marketOpts) =>
          lookupLiveCryptoPrice({ cryptoId: marketOpts?.cryptoId }),
        getMetalsPrice: (marketOpts) =>
          lookupLiveMetalsPrice({ metalSymbol: marketOpts?.metalSymbol }),
      },
      currentTime: {
        getCurrentTime: (opts) => lookupCurrentTime({ place: opts?.place, kind: opts?.kind }),
      },
      situational: {
        earthquakes: lookupEarthquakes,
        weatherAlerts: lookupWeatherAlerts,
        spaceWeather: lookupSpaceWeather,
        naturalEvents: lookupNaturalEvents,
        exchangeRate: lookupExchangeRate,
        hackerNews: lookupHackerNews,
      },
      lights,
      addBriefingModule: async (request) => {
        const { speech } = await createBriefingModuleFromAsk({
          request,
          llm: (messages) => registeredLlm(registry, llmIds, messages),
        });
        return speech;
      },
      invalidateBriefingCache: async () => {
        await briefing.invalidateTodayCache();
        return "I've cleared today's daily briefing cache. The next briefing will rebuild from live sources.";
      },
    } }),
  });
  await session.start();

  return { session, agents, startedAt: now, homeContext };
}

/** Background or awaited harness work for a live2 ingest shortcut. */
export async function delegateTextSessionTask(
  parts: SessionKeyParts,
  task: { category: TaskCategory; description: string },
): Promise<AgentDelegationResult> {
  const key = conversationSessionKey(parts);
  let runtime = runtimes.get(key);
  if (!runtime) {
    runtime = await buildRuntime(key, parts);
    runtimes.set(key, runtime);
  }
  return runtime.agents.delegate({
    correlationId: `corr_${Date.now().toString(36)}`,
    taskDescription: task.description,
    taskCategory: task.category,
    conversationContext: task.description,
    permissions: ["agent.delegate"],
    requestedOutputFormat: "text",
    confirmationRequired: false,
    timeoutMs: 600_000,
  });
}

export async function getTextSession(
  parts: SessionKeyParts = {},
): Promise<SessionOrchestrator> {
  const key = conversationSessionKey(parts);
  let runtime = runtimes.get(key);
  if (!runtime) {
    runtime = await buildRuntime(key, parts);
    runtimes.set(key, runtime);
  }
  if (parts.householdId) runtime.homeContext.householdId = parts.householdId;
  return runtime.session;
}

export function setHomeDeviceToken(parts: SessionKeyParts, deviceToken?: string): void {
  const key = conversationSessionKey(parts);
  const runtime = runtimes.get(key);
  if (runtime) runtime.homeContext.deviceToken = deviceToken;
}

export async function cancelTextSession(parts: SessionKeyParts): Promise<boolean> {
  const key = conversationSessionKey(parts);
  const runtime = runtimes.get(key);
  if (!runtime) return false;
  await runtime.session.cancel("user_cancellation");
  return true;
}

export async function resetTextSession(parts: SessionKeyParts): Promise<void> {
  const key = conversationSessionKey(parts);
  const runtime = runtimes.get(key);
  if (runtime) {
    try {
      await runtime.session.cancel("user_cancellation");
    } catch {
      // ignore
    }
    runtimes.delete(key);
  }
}

/** Reset between tests. */
export function resetTextSessionForTests(): void {
  runtimes.clear();
}

/** Used by GET /health */
export function sidecarRuntimeReady(): { sessions: number; openai: boolean } {
  return {
    sessions: runtimes.size,
    openai: Boolean(process.env.OPENAI_API_KEY?.trim()),
  };
}

/** Warm default OIP provider so /health can report memory ready. */
export async function warmupSidecarMemory(): Promise<{ ok: boolean; path: string }> {
  const profileId = process.env.ALFRED_PROFILE_ID || "profile.default";
  const oip = oipForProfile(profileId);
  await oip.inspect(1);
  return { ok: true, path: oip.path };
}

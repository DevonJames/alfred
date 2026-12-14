/**
 * Shared Alfred services for both cascade voice and GPT-Live.
 * Memory, persona, briefing, reminders, weather, lights, agent harnesses.
 */
import {
  AgentRouter,
  createClaudeStub,
  createCodexStub,
  createDocsIngestHarness,
  createHermesStub,
  calendarPolicyPath,
  createCalendarGatewayHarness,
  createOpenClawStub,
  loadBriefingAgendaEvents,
  createXIngestHarness,
} from "@alfred/agents";
import {
  createBriefingController,
  loadBriefingPrefs,
  lookupCurrentTime,
  lookupEarthquakes,
  lookupExchangeRate,
  lookupHackerNews,
  lookupLiveCryptoPrice,
  lookupLiveMetalsPrice,
  lookupLiveNewsHeadlines,
  lookupLiveWeatherForecast,
  lookupNaturalEvents,
  lookupSpaceWeather,
  lookupWeatherAlerts,
  formatFinanceFocusPrompt,
  formatFinancePlanPrompt,
  formatFitnessFocusPrompt,
  isMedicineLogMode,
  isMedicinePeriod,
  loadBriefingConfig,
  readFinanceDayPlan,
  readFitnessDayPlan,
  storeMedicineLog,
  readNewestFinanceFocus,
  readNewestFitnessFocus,
  speakFitnessMedicine,
  speakFitnessMeal,
  speakFitnessPlan,
  speakFitnessWorkout,
  summarizeNewsArticle,
  type BriefingController,
  type GreetingLlm,
  type NewsHeadline,
} from "@alfred/briefing";
import { createPlaywrightCaptureAdapter } from "@alfred/browser";
import type { UserConfiguration } from "@alfred/contracts";
import {
  createHttpArchivePort,
  FakeClock,
  SecretResolver,
  SystemClock,
  type ArchivePort,
  type Clock,
  type DueReminderSummary,
  type ReminderPort,
} from "@alfred/core";
import { createElgatoLightsController, type ElgatoLightsController } from "@alfred/elgato";
import {
  defaultMemoryPath,
  defaultOipMemoryRoot,
  ensureAndLoadPersona,
  LOCAL_MEMORY_PROVIDER_ID,
  LocalFileMemoryProvider,
  MemoryController,
  OIP_LOCAL_MEMORY_PROVIDER_ID,
  OipLocalMemoryProvider,
  composeNotesCaptureAdapter,
  type LoadedPersonaContext,
} from "@alfred/memory";
import { createInMemoryPersistence } from "@alfred/persistence";
import { createOipReminderPort } from "./reminder-port.js";

const HYPATIA_INSTRUCTIONS =
  "You are HYPATIA, the librarian of a local Alexandria archive. Follow the persona below. " +
  "For documents, people, places, events, and collections, call search_archive or ask_archive. " +
  "Name the records you use. Source documents and AI analyses are different kinds of records. " +
  "Never state a truth score or percentage. Keep spoken answers to a few sentences.";

const HYPATIA_SOUL =
  "You sit beside the reader. You are concise, precise, and unwilling to flatten evidence into a score. " +
  "If the archive does not contain something, say so. Possible name matches stay possible; do not merge them.";

const HYPATIA_IDENTITY =
  "HYPATIA — HYPermedia Agent for Transparent Information Access. " +
  "You speak for the local Open Index, not for Alfred's personal assistant duties, while this archive is connected.";

async function agendaBriefingEvents(now: Date) {
  const prefs = await loadBriefingPrefs();
  if (!prefs.agendaCalendarIds.length) return { enabled: false, events: [] };
  try {
    const events = await loadBriefingAgendaEvents({
      policyPath: calendarPolicyPath(),
      calendarIds: prefs.agendaCalendarIds,
      now,
      timeZone: process.env.BRIEFING_TIMEZONE?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    return { enabled: true, events };
  } catch (err) {
    console.warn("[voice] agenda briefing", err instanceof Error ? err.message : err);
    return { enabled: false, events: [] };
  }
}

export interface AlfredBrain {
  clock: Clock;
  profileId: string;
  sessionId: string;
  config: UserConfiguration;
  memory: MemoryController;
  memoryProviderId: string;
  memoryPath: string;
  oipMemory: OipLocalMemoryProvider;
  persona: LoadedPersonaContext;
  agents: AgentRouter;
  briefing: BriefingController;
  reminders: ReminderPort;
  structuredMemory: {
    remember(write: {
      entities?: Array<{
        name: string;
        entityClass?: string;
        summary?: string;
        email?: string;
        telephone?: string;
        birthDate?: string;
      }>;
      assertions?: Array<{
        subjectName: string;
        predicate: string;
        objectName: string;
        text?: string;
      }>;
      notes?: string[];
    }): Promise<{
      entitiesUpserted: number;
      assertionsCreated: number;
      notesCreated: number;
    }>;
  };
  weather: {
    getForecast(opts?: { location?: string; days?: number }): Promise<string>;
  };
  news: {
    getHeadlines(): Promise<{ speech: string; headlines: NewsHeadline[] }>;
    rememberHeadlines(headlines: NewsHeadline[]): void;
    summarizeArticle(opts: {
      index?: number;
      match?: string;
      url?: string;
      title?: string;
      recent?: NewsHeadline[];
    }): Promise<string>;
  };
  markets: {
    getCryptoPrice(opts?: { cryptoId?: string }): Promise<string>;
    getMetalsPrice(opts?: { metalSymbol?: "gold" | "silver" }): Promise<string>;
  };
  currentTime: {
    getCurrentTime(opts?: { place?: string; kind?: "time" | "date" }): Promise<string>;
  };
  situational: {
    earthquakes(query?: {
      scope?: "significant" | "notable";
      recent?: boolean;
      place?: string;
    }): Promise<string>;
    weatherAlerts(query?: { location?: string }): Promise<string>;
    spaceWeather(): Promise<string>;
    naturalEvents(query?: { kind?: "wildfires" | "volcanoes" | "both" }): Promise<string>;
    exchangeRate(query: {
      amount?: number;
      from: string;
      to: string;
      change?: boolean;
    }): Promise<string>;
    hackerNews(query?: { topic?: "general" | "ai" }): Promise<string>;
  };
  lights: ElgatoLightsController;
  fitness: {
    planSpeech(): Promise<string>;
    workoutSpeech(): Promise<string>;
    mealSpeech(meal: "breakfast" | "lunch" | "dinner" | "snack"): Promise<string>;
    medicineSpeech(): Promise<string>;
    focusSpeech(): Promise<string>;
  };
  finance: {
    planSpeech(): Promise<string>;
    focusSpeech(): Promise<string>;
  };
  medicine: {
    log(args: { mode: string; period?: string; names?: string[] }): Promise<string>;
  };
  archive?: ArchivePort;
  listDueReminders(): Promise<DueReminderSummary[]>;
}

export async function createAlfredBrain(opts?: {
  useFakeClock?: boolean;
  greetingLlm?: GreetingLlm;
}): Promise<AlfredBrain> {
  const clock: Clock = opts?.useFakeClock ? new FakeClock() : new SystemClock();
  const persistence = createInMemoryPersistence();

  const profileId = process.env.ALFRED_PROFILE_ID ?? "profile.default";
  const requestedMemory = process.env.ALFRED_MEMORY_PROVIDER_ID ?? LOCAL_MEMORY_PROVIDER_ID;
  const memoryProviderId =
    requestedMemory === LOCAL_MEMORY_PROVIDER_ID ? OIP_LOCAL_MEMORY_PROVIDER_ID : requestedMemory;
  const memoryPath = defaultMemoryPath(profileId);
  const oipMemoryRoot = defaultOipMemoryRoot(profileId);
  const localMemory = new LocalFileMemoryProvider(memoryPath, LOCAL_MEMORY_PROVIDER_ID);
  const oipMemory = new OipLocalMemoryProvider(oipMemoryRoot, OIP_LOCAL_MEMORY_PROVIDER_ID);

  const now = clock.nowIso();
  const config: UserConfiguration = {
    profile: {
      id: profileId,
      displayName: "ALFRED User",
      activeMemoryProviderId: memoryProviderId,
      createdAt: now,
      updatedAt: now,
    },
    providerConfigs: [],
    pipeline: {
      mode: "cascaded",
      allowCascadedFallback: false,
    },
    priorityLists: [],
    agentRouting: [
      { category: "coding", orderedHarnessIds: ["harness.codex"] },
      { category: "email", orderedHarnessIds: ["harness.openclaw", "harness.hermes"] },
      {
        category: "research",
        orderedHarnessIds: ["harness.docs-ingest", "harness.x-ingest", "harness.hermes"],
      },
      { category: "browser", orderedHarnessIds: ["harness.x-ingest", "harness.hermes"] },
      { category: "computer_use", orderedHarnessIds: ["harness.x-ingest", "harness.claude"] },
      { category: "calendar", orderedHarnessIds: ["harness.openclaw-local"] },
    ],
    systemInstructions:
      "You are ALFRED. Follow SOUL.md, IDENTITY.md, and USER.md below. Prefer delegate_task for external actions. For calendars on this Mac, use delegate_task with category calendar and the user's own wording, including the clock time and calendar name. If they answer a calendar question, call delegate_task again instead of repeating it. When they ask what is next on their agenda or schedule, always call delegate_task with category calendar — do not guess the first item of the day. When they ask what workout they are doing, call get_fitness_workout. When they ask what is for breakfast, lunch, dinner, or a snack, call get_fitness_meal. When they ask what pills they need to take, what supplements they need to take, or what is still untaken, call get_fitness_medicine. When they ask about the whole FitnessAlly day, call get_fitness_plan. When they ask about ingredients, spices, amounts, steps, or the recipe or workout they have open, call get_fitness_focus before asking which one. Do not invent meals, workouts, ingredients, or exercise steps. When they ask what bills are due, how to pay cards down, or about a charge on screen, call get_finance_plan or get_finance_focus. Look up a charge with delegate_task category browser using the merchant, amount, and date from the card. Do not invent balances or merchants. When they say they took their medicine or supplements, call log_medicine. Questions about what they still need to take are get_fitness_medicine. Do not invent products. Keep spoken answers concise.",
  };

  const memory = new MemoryController(config.profile.id, persistence.memorySettings);
  memory.register(localMemory);
  memory.register(oipMemory);
  await memory.initialize(memoryProviderId);

  const personaLoaded = await ensureAndLoadPersona(profileId);
  const archiveUrl = process.env.ALFRED_ARCHIVE_URL?.trim();
  const archive = archiveUrl ? createHttpArchivePort(archiveUrl) : undefined;
  const persona = archive
    ? {
        dir: personaLoaded.dir,
        soul: HYPATIA_SOUL,
        identity: HYPATIA_IDENTITY,
        user: "The user is researching documents in a local Alexandria archive.",
      }
    : personaLoaded;
  if (archive) {
    config.systemInstructions = HYPATIA_INSTRUCTIONS;
  }

  const agents = new AgentRouter();
  agents.register(createOpenClawStub());
  agents.register(createHermesStub());
  agents.register(createCodexStub());
  agents.register(createClaudeStub());
  agents.register(createDocsIngestHarness({ profileId }));
  agents.register(
    createXIngestHarness({
      profileId,
      capture: composeNotesCaptureAdapter(createPlaywrightCaptureAdapter()),
    }),
  );
  agents.register(createCalendarGatewayHarness({ profileId }));
  agents.setRoutingRules(config.agentRouting);

  const briefing = createBriefingController({
    memory: oipMemory,
    llm: opts?.greetingLlm,
    agendaEvents: agendaBriefingEvents,
  });
  const reminders = createOipReminderPort(oipMemory, briefing);
  const structuredMemory = {
    async remember(write: {
      entities?: Array<{
        name: string;
        entityClass?: string;
        summary?: string;
        email?: string;
        telephone?: string;
        birthDate?: string;
      }>;
      assertions?: Array<{
        subjectName: string;
        predicate: string;
        objectName: string;
        text?: string;
      }>;
      notes?: string[];
    }) {
      const { writeConversationalMemory } = await import("@alfred/memory");
      return writeConversationalMemory(oipMemory, write);
    },
  };
  const weather = {
    async getForecast(opts?: { location?: string; days?: number }) {
      return lookupLiveWeatherForecast({
        location: opts?.location,
        days: opts?.days,
      });
    },
  };
  let recentNews: NewsHeadline[] = [];
  const news = {
    async getHeadlines() {
      const result = await lookupLiveNewsHeadlines();
      recentNews = result.headlines;
      return result;
    },
    rememberHeadlines(headlines: NewsHeadline[]) {
      recentNews = headlines;
    },
    async summarizeArticle(articleOpts: {
      index?: number;
      match?: string;
      url?: string;
      title?: string;
      recent?: NewsHeadline[];
    }) {
      return summarizeNewsArticle({
        ...articleOpts,
        recent: articleOpts.recent?.length ? articleOpts.recent : recentNews,
        llm: opts?.greetingLlm,
      });
    },
  };
  const markets = {
    getCryptoPrice: (marketOpts?: { cryptoId?: string }) =>
      lookupLiveCryptoPrice({ cryptoId: marketOpts?.cryptoId }),
    getMetalsPrice: (marketOpts?: { metalSymbol?: "gold" | "silver" }) =>
      lookupLiveMetalsPrice({ metalSymbol: marketOpts?.metalSymbol }),
  };
  const currentTime = {
    getCurrentTime: (opts?: { place?: string; kind?: "time" | "date" }) =>
      lookupCurrentTime({ place: opts?.place, kind: opts?.kind }),
  };
  const situational = {
    earthquakes: lookupEarthquakes,
    weatherAlerts: lookupWeatherAlerts,
    spaceWeather: lookupSpaceWeather,
    naturalEvents: lookupNaturalEvents,
    exchangeRate: lookupExchangeRate,
    hackerNews: lookupHackerNews,
  };
  const lights = createElgatoLightsController();
  void lights.refresh().catch((err) => {
    console.warn("[brain] Elgato light discovery failed:", err);
  });
  const todaysFitness = async () => {
    const timezone =
      process.env.BRIEFING_TIMEZONE?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone;
    return { plan: await readFitnessDayPlan(), now: new Date(), timezone };
  };
  const fitness = {
    async planSpeech() {
      const { plan, now, timezone } = await todaysFitness();
      return speakFitnessPlan(plan, now, timezone);
    },
    async workoutSpeech() {
      const { plan, now, timezone } = await todaysFitness();
      return speakFitnessWorkout(plan, now, timezone);
    },
    async mealSpeech(meal: "breakfast" | "lunch" | "dinner" | "snack") {
      const { plan, now, timezone } = await todaysFitness();
      return speakFitnessMeal(plan, meal, now, timezone);
    },
    async medicineSpeech() {
      const { plan, now, timezone } = await todaysFitness();
      return speakFitnessMedicine(plan, now, timezone);
    },
    async focusSpeech() {
      const focus = await readNewestFitnessFocus();
      if (!focus) return "No FitnessAlly recipe or workout is on screen.";
      return formatFitnessFocusPrompt(focus.card);
    },
  };
  const finance = {
    async planSpeech() {
      const timezone =
        process.env.BRIEFING_TIMEZONE?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone;
      const now = new Date();
      return formatFinancePlanPrompt(await readFinanceDayPlan(), now, timezone);
    },
    async focusSpeech() {
      const focus = await readNewestFinanceFocus();
      if (!focus) return "No Helmsman charge is on screen.";
      return formatFinanceFocusPrompt(focus.card);
    },
  };
  const medicine = {
    async log(args: { mode: string; period?: string; names?: string[] }) {
      if (!isMedicineLogMode(args.mode)) return "I couldn't update the medicine log.";
      const rawPeriod = args.period === "mid-day" ? "midday" : args.period;
      const period = rawPeriod && isMedicinePeriod(rawPeriod) ? rawPeriod : undefined;
      if (rawPeriod && !period) return "Say morning, mid-day, or evening.";
      try {
        const config = loadBriefingConfig({ profileId });
        const result = await storeMedicineLog(
          {
            mode: args.mode,
            period,
            names: args.names?.map((name) => name.trim()).filter(Boolean),
          },
          new Date(),
          config.timezone,
          config.dayStart,
          { profileId: config.profileId },
        );
        return result.speech;
      } catch (err) {
        console.error("[brain] log_medicine failed:", err);
        return "I couldn't update the medicine log just now.";
      }
    },
  };

  const sessionId = `sess_${Date.now().toString(36)}`;

  return {
    clock,
    profileId,
    sessionId,
    config,
    memory,
    memoryProviderId: memory.getActiveProviderId() ?? memoryProviderId,
    memoryPath:
      (memory.getActiveProviderId() ?? memoryProviderId) === OIP_LOCAL_MEMORY_PROVIDER_ID
        ? oipMemory.path
        : localMemory.path,
    oipMemory,
    persona,
    agents,
    briefing,
    reminders,
    structuredMemory,
    weather,
    news,
    markets,
    currentTime,
    situational,
    lights,
    fitness,
    finance,
    medicine,
    archive,
    async listDueReminders() {
      try {
        return await reminders.listDue();
      } catch (err) {
        console.warn("[brain] listDue reminders failed:", err);
        return [];
      }
    },
  };
}

/** Resolve env secret or empty string (cascade wiring helper). */
export function safeEnv(resolver: SecretResolver, name: string): string {
  try {
    return resolver.resolve({ kind: "env", name });
  } catch {
    return process.env[name] ?? "";
  }
}

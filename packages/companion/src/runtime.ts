/**
 * Installable companion runtime for another application.
 *
 * The game owns the microphone and the speaker. This package owns the
 * profile, the local memory store, and the model reply.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import type { LLMProvider } from "@alfred/contracts";
import type { AgentDelegationResult, UserConfiguration } from "@alfred/contracts";
import { SessionOrchestrator, SystemClock, type AgentRouterPort } from "@alfred/core";
import {
  loadPersonaContext,
  MemoryController,
  OIP_LOCAL_MEMORY_PROVIDER_ID,
  OipLocalMemoryProvider,
} from "@alfred/memory";
import { createInMemoryPersistence } from "@alfred/persistence";
import { OpenAiResponsesLLMProvider } from "@alfred/provider-openai";
import { FakeSTTProvider, FakeTTSProvider, ProviderRegistry } from "@alfred/providers";
import {
  formatCommandCatalog,
  takeCommandChoice,
  type CompanionCommandOffer,
  type CompanionReply,
} from "./commands.js";
import {
  companionProfile,
  type CompanionId,
  type CompanionProfile,
} from "./profiles.js";

const SNAPSHOT_MAX = 4000;
const STT_ID = "stt.companion.fake";
const TTS_ID = "tts.companion.fake";

export interface CreateCompanionOptions {
  /** Built-in ship profile, or a custom profile with the same shape. */
  profile: CompanionId | CompanionProfile;
  /**
   * Private directory for this companion. Persona files and the memory store
   * are created inside it. Existing persona files are left as they are.
   */
  dataDir: string;
  /** OpenAI key. Omit when `llm` is injected, as in tests. */
  apiKey?: string;
  /** Speech voice id the game passes to its own speech service. */
  voiceId?: string;
  /** Replace the model. Tests use this to avoid a network call. */
  llm?: LLMProvider;
}

export interface CompanionHit {
  id: string;
  text: string;
}

export interface Companion {
  profile: CompanionProfile;
  dataDir: string;
  personaDir: string;
  memoryDir: string;
  voiceId?: string;
  setSituation(snapshot: string): void;
  situation(): string | undefined;
  /** Replace the command catalog. An empty list means respond().command is always null. */
  setCommands(commands: CompanionCommandOffer[]): void;
  /** Spoken line, plus at most one command chosen from the current catalog. */
  respond(text: string): Promise<CompanionReply>;
  say(text: string): Promise<string>;
  search(text: string, limit?: number): Promise<CompanionHit[]>;
  remember(text: string, name?: string): Promise<void>;
  close(): Promise<void>;
}

export async function createCompanion(options: CreateCompanionOptions): Promise<Companion> {
  const profile = typeof options.profile === "string" ? companionProfile(options.profile) : options.profile;
  const dataDir = path.resolve(options.dataDir);
  const personaDir = path.join(dataDir, "persona");
  const memoryDir = path.join(dataDir, "memory-oip");
  await seedPersona(personaDir, profile);

  const memory = new OipLocalMemoryProvider(memoryDir);
  const clock = new SystemClock();
  const persistence = createInMemoryPersistence();
  const registry = new ProviderRegistry();
  const llm = options.llm ?? openAiLlm(options.apiKey);
  registry.registerLlm(llm);
  registry.registerStt(new FakeSTTProvider(STT_ID, clock));
  registry.registerTts(new FakeTTSProvider(TTS_ID, clock));

  const controller = new MemoryController(profile.id, persistence.memorySettings);
  controller.register(memory);
  await controller.initialize(OIP_LOCAL_MEMORY_PROVIDER_ID);

  const now = new Date().toISOString();
  const config: UserConfiguration = {
    profile: {
      id: profile.id,
      displayName: profile.displayName,
      activeMemoryProviderId: OIP_LOCAL_MEMORY_PROVIDER_ID,
      createdAt: now,
      updatedAt: now,
    },
    providerConfigs: [],
    pipeline: {
      mode: "cascaded",
      allowCascadedFallback: false,
      sttPriority: { modality: "stt", orderedProviderIds: [STT_ID], settings: failoverSettings() },
      llmPriority: { modality: "llm", orderedProviderIds: [llm.manifest.id], settings: failoverSettings() },
      ttsPriority: { modality: "tts", orderedProviderIds: [TTS_ID], settings: failoverSettings() },
    },
    priorityLists: [],
    agentRouting: [],
    systemInstructions: profile.instructions,
  };

  const session = new SessionOrchestrator({
    sessionId: `companion_${profile.id}`,
    profileId: profile.id,
    config,
    persistence,
    providers: registry,
    memory: controller,
    agents: silentAgents,
    clock,
    personaContext: await loadPersonaContext(personaDir),
    speech: { chunkDurationMs: 0, charsPerChunk: 10_000 },
    toolsEnabled: false,
  });
  await session.start();

  let situation = "";
  let commands: CompanionCommandOffer[] = [];

  async function respond(text: string): Promise<CompanionReply> {
    const heard = text.trim();
    if (!heard) return { text: "", command: null };
    let reply = "";
    await session.handleUserUtterance({
      text: heard,
      extraSystem: turnContext(situation, commands),
      onToken: (delta) => {
        reply += delta;
      },
    });
    return takeCommandChoice(reply, commands);
  }

  return {
    profile,
    dataDir,
    personaDir,
    memoryDir,
    voiceId: options.voiceId?.trim() || undefined,
    setSituation(snapshot: string) {
      situation = snapshot.trim().slice(0, SNAPSHOT_MAX);
    },
    situation() {
      return situation || undefined;
    },
    setCommands(next: CompanionCommandOffer[]) {
      commands = next.map((offer) => ({
        name: offer.name,
        description: offer.description,
        args: offer.args ? [...offer.args] : undefined,
      }));
    },
    respond,
    say(text: string) {
      return respond(text).then((reply) => reply.text);
    },
    async search(text: string, limit = 5) {
      const result = await memory.retrieve({ text, profileId: profile.id, limit });
      return result.items.map((item) => ({
        id: item.id,
        text: item.content,
      }));
    },
    async remember(text: string, name?: string) {
      const body = text.trim();
      if (!body) return;
      const title = (name?.trim() || body).slice(0, 80);
      await memory.createRecord("Observation", {
        text: body,
        name: title,
        observedAt: new Date().toISOString(),
        schema: { "@type": "CreativeWork", text: body, name: title },
      });
    },
    async close() {
      /* The session and the memory files stay on disk for the next launch. */
    },
  };
}

async function seedPersona(dir: string, profile: CompanionProfile): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeIfMissing(
    path.join(dir, "SOUL.md"),
    `# SOUL.md — ${profile.displayName}\n\n${profile.instructions}\n`,
  );
  await writeIfMissing(
    path.join(dir, "IDENTITY.md"),
    `# IDENTITY.md\n\n- **Name:** ${profile.displayName}\n- **Creature:** Ship's computer\n- **Vibe:** Calm, precise, short enough to speak\n`,
  );
  await writeIfMissing(
    path.join(dir, "USER.md"),
    `# USER.md\n\n## Profile\n\n- **Name:** Captain\n- **What to call them:** Captain\n`,
  );
}

async function writeIfMissing(file: string, contents: string): Promise<void> {
  if (existsSync(file)) return;
  await writeFile(file, contents, "utf8");
}

function turnContext(situation: string, commands: readonly CompanionCommandOffer[]): string | undefined {
  const parts: string[] = [];
  if (situation) parts.push(`CURRENT SHIP\n${situation}`);
  if (commands.length) parts.push(formatCommandCatalog(commands));
  return parts.length ? parts.join("\n\n") : undefined;
}

function openAiLlm(apiKey: string | undefined): LLMProvider {
  const key = apiKey?.trim() || process.env.OPENAI_API_KEY?.trim();
  if (!key) throw new Error("Pass apiKey, or set OPENAI_API_KEY, to start a companion.");
  return new OpenAiResponsesLLMProvider({ apiKey: key });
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

const silentAgents: AgentRouterPort = {
  async delegate(request): Promise<AgentDelegationResult> {
    return {
      correlationId: request.correlationId,
      harnessId: "none",
      status: "failed",
      output: "",
      error: "This companion has no external tools.",
      metadata: {},
    };
  },
};

import {
  EventLedger,
  isLocalOnly,
  loadStoredLlmProviderPrefs,
  NoopObservability,
  orderedCloudLlmSlots,
  ResponseLedger,
  ConversationStateMachine,
  SecretResolver,
  VoiceSessionController,
  type Clock,
} from "@alfred/core";
import { LiveKitMediaBridge } from "@alfred/livekit";
import { createInMemoryPersistence } from "@alfred/persistence";
import { conversationHistoryPort } from "./conversation-history.js";
import { briefingAllowedForIdentities } from "./companion-voice.js";
import { financeOwnsVoice, fitnessAllyOwnsVoice, roomIdentities } from "./fitness-room.js";
import {
  DEEPGRAM_FLUX_PROVIDER_ID,
  DeepgramFluxSTTProvider,
} from "@alfred/provider-deepgram";
import {
  APPLE_ONDEVICE_STT_PROVIDER_ID,
  AppleOnDeviceSTTProvider,
} from "@alfred/provider-apple-stt";
import {
  DEFAULT_ALFRED_VOICE_ID,
  ELEVENLABS_FLASH_PROVIDER_ID,
  ElevenLabsFlashTTSProvider,
  RECOMMENDED_TTS_PRIORITY,
} from "@alfred/provider-elevenlabs";
import { LOCAL_LLAMA_PROVIDER_ID, LOCAL_TEXT_TTS_PROVIDER_ID, LocalLlamaLLMProvider, LocalTextTTSProvider } from "@alfred/provider-local";
import { OpenAiResponsesLLMProvider } from "@alfred/provider-openai";
import { VeniceLLMProvider, veniceApiKey } from "@alfred/provider-venice";
import { resolveGrokApiKey, XaiGrokLLMProvider } from "@alfred/provider-xai";
import { ProviderRegistry } from "@alfred/providers";
import type { GreetingLlm } from "@alfred/briefing";
import { createAlfredBrain, safeEnv, type AlfredBrain } from "./brain.js";
import { readSelectedElevenLabsVoiceId } from "./voice-choice-file.js";

const failoverSettings = {
  connectionTimeoutMs: 5_000,
  firstTokenTimeoutMs: 10_000,
  totalRequestTimeoutMs: 60_000,
  /** Fail over on first eligible failure so billing death does not burn a turn. */
  consecutiveFailureThreshold: 1,
  cooldownMs: 30_000,
  retryPrimaryIntervalMs: 300_000,
  manualPin: false,
};

export interface VoiceRuntime {
  media: LiveKitMediaBridge;
  voice: VoiceSessionController;
  registry: ProviderRegistry;
  config: AlfredBrain["config"];
  clock: Clock;
  memory: AlfredBrain["memory"];
  memoryProviderId: string;
  memoryPath: string;
  persona: AlfredBrain["persona"];
}

export async function createCascadedVoiceRuntime(opts?: {
  useFakeClock?: boolean;
}): Promise<VoiceRuntime> {
  const secrets = new SecretResolver();
  const deepgramKey = safeEnv(secrets, "DEEPGRAM_API_KEY");
  const openaiKey = safeEnv(secrets, "OPENAI_API_KEY");
  const elevenKey = safeEnv(secrets, "ELEVENLABS_API_KEY") || safeEnv(secrets, "ELEVEN_API_KEY");
  const localOnly = isLocalOnly();

  const registry = new ProviderRegistry();
  const sttOrderedIds: string[] = [];
  if (!localOnly && deepgramKey) {
    registry.registerStt(
      new DeepgramFluxSTTProvider({
        apiKey: deepgramKey,
        model: "flux-general-en",
        eagerEotThreshold: 0.4,
      }),
    );
    sttOrderedIds.push(DEEPGRAM_FLUX_PROVIDER_ID);
  } else if (localOnly) {
    console.warn(
      "[voice] Local-only mode — cloud speech recognition is off. Using Apple on-device STT.",
    );
  } else {
    console.warn("[voice] DEEPGRAM_API_KEY unset — using Apple on-device STT if available");
  }
  // Apple's helper aborts (SIGABRT) when Speech permission is blocked, and Deepgram
  // closes idle sockets every few minutes. Using Apple as that failover respawns
  // the crashing helper. Keep it only when Deepgram is not configured.
  if ((localOnly || !deepgramKey) && process.platform === "darwin") {
    registry.registerStt(new AppleOnDeviceSTTProvider());
    sttOrderedIds.push(APPLE_ONDEVICE_STT_PROVIDER_ID);
  }
  if (sttOrderedIds.length === 0) {
    console.error(
      "[voice] No STT providers available (need DEEPGRAM_API_KEY or macOS Apple Speech)",
    );
  }
  const grokKey = resolveGrokApiKey();
  const veniceKey = veniceApiKey();
  const providerPrefs = await loadStoredLlmProviderPrefs();
  const cloudSlots = localOnly
    ? []
    : orderedCloudLlmSlots(providerPrefs.primary, providerPrefs.secondary, {
        venice: veniceKey,
        openai: openaiKey,
        xai: grokKey,
      });
  if (localOnly) {
    registry.registerLlm(new LocalLlamaLLMProvider());
    console.log("[voice] Local-only mode — chat uses the workstation model");
  } else {
    for (const slot of cloudSlots) {
      if (slot.provider === "venice" && veniceKey) {
        registry.registerLlm(new VeniceLLMProvider({ apiKey: veniceKey, model: slot.model }));
      } else if (slot.provider === "openai" && openaiKey) {
        registry.registerLlm(
          new OpenAiResponsesLLMProvider({ apiKey: openaiKey, defaultModel: slot.model }),
        );
      } else if (slot.provider === "xai" && grokKey) {
        registry.registerLlm(new XaiGrokLLMProvider({ apiKey: grokKey, model: slot.model }));
      }
    }
    if (!cloudSlots.length) {
      console.warn("[voice] No cloud LLM key for the primary or secondary provider");
    }
    registry.registerLlm(new LocalLlamaLLMProvider());
  }
  if (localOnly) {
    registry.registerTts(new LocalTextTTSProvider());
    console.log("[voice] Local-only mode — replies are captions. Set a local speech server later to hear them.");
  } else {
    registry.registerTts(
      new ElevenLabsFlashTTSProvider({
        apiKey: elevenKey,
        voiceId: process.env.ELEVENLABS_VOICE_ID ?? DEFAULT_ALFRED_VOICE_ID,
        resolveVoiceId: readSelectedElevenLabsVoiceId,
        modelId: "eleven_flash_v2_5",
        sampleRate: 24_000,
      }),
    );
  }

  const llmOrderedIds = localOnly
    ? [LOCAL_LLAMA_PROVIDER_ID]
    : [...cloudSlots.map((slot) => slot.providerId), LOCAL_LLAMA_PROVIDER_ID];

  const greetingLlm: GreetingLlm = async (messages) => {
    for (const llmId of llmOrderedIds) {
      try {
        const llm = registry.getLlm(llmId);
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
        if (!failed && text) return text;
      } catch {
        /* try next */
      }
    }
    return "";
  };

  const brain = await createAlfredBrain({
    useFakeClock: opts?.useFakeClock,
    greetingLlm,
  });

  brain.config.pipeline = {
    mode: "cascaded",
    allowCascadedFallback: false,
    sttPriority: {
      modality: "stt",
      orderedProviderIds: sttOrderedIds.length
        ? sttOrderedIds
        : [DEEPGRAM_FLUX_PROVIDER_ID],
      settings: { ...failoverSettings },
    },
    llmPriority: {
      modality: "llm",
      orderedProviderIds: llmOrderedIds,
      settings: { ...failoverSettings },
    },
    ttsPriority: {
      modality: "tts",
      orderedProviderIds: localOnly
        ? [LOCAL_TEXT_TTS_PROVIDER_ID]
        : [ELEVENLABS_FLASH_PROVIDER_ID, ...RECOMMENDED_TTS_PRIORITY.slice(1)],
      settings: { ...failoverSettings },
    },
  };

  const persistence = createInMemoryPersistence();
  const events = new EventLedger(persistence.events, brain.clock, new NoopObservability());
  const fsm = new ConversationStateMachine(brain.sessionId, events);
  const responseLedger = new ResponseLedger(persistence.responseLedgers, events, brain.clock);
  const media = new LiveKitMediaBridge();

  const voice = new VoiceSessionController({
    sessionId: brain.sessionId,
    profileId: brain.profileId,
    config: brain.config,
    clock: brain.clock,
    events,
    fsm,
    responseLedger,
    providers: registry,
    memory: brain.memory,
    agents: brain.agents,
    media,
    personaContext: brain.persona,
    briefing: brain.briefing,
    briefingAllowed: () => briefingAllowedForIdentities(roomIdentities()),
    reminders: brain.reminders,
    structuredMemory: brain.structuredMemory,
    saveNvcFeedback: async (rubric) => {
      const { saveNvcPracticeFeedback } = await import("./nvc-save.js");
      return saveNvcPracticeFeedback(brain, rubric);
    },
    weather: brain.weather,
    news: brain.news,
    markets: brain.markets,
    currentTime: brain.currentTime,
    situational: brain.situational,
    lights: brain.lights,
    fitness: brain.fitness,
    finance: brain.finance,
    medicine: brain.medicine,
    fitnessContext: async () => {
      if (!fitnessAllyOwnsVoice()) return undefined;
      const speech = await brain.fitness.focusSpeech();
      return speech.startsWith("No FitnessAlly") ? undefined : speech;
    },
    financeContext: async () => {
      if (!financeOwnsVoice()) return undefined;
      const speech = await brain.finance.focusSpeech();
      return speech.startsWith("No Helmsman") ? undefined : speech;
    },
    archive: brain.archive,
    conversationHistory: conversationHistoryPort(),
  });

  return {
    media,
    voice,
    registry,
    config: brain.config,
    clock: brain.clock,
    memory: brain.memory,
    memoryProviderId: brain.memoryProviderId,
    memoryPath: brain.memoryPath,
    persona: brain.persona,
  };
}

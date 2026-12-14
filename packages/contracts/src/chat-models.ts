/** Chat models Alfred's LLM adapters serve (OpenAI, xAI, and a running local model). */

export type ChatModelProvider = "openai" | "xai" | "local" | "venice";

export type ChatModel = {
  id: string;
  provider: ChatModelProvider;
  label: string;
  reasoning: boolean;
  contextWindow: number;
  llmProviderId: string;
};

export const OPENAI_LLM_PROVIDER_ID = "llm.openai.terra";
export const XAI_LLM_PROVIDER_ID = "llm.xai.grok";
export const LOCAL_LLM_PROVIDER_ID = "llm.local.llama";
export const VENICE_CHAT_PROVIDER_ID = "llm.venice";
export const LOCAL_CHAT_MODEL_PREFIX = "local:";

export const DEFAULT_CHAT_MODEL_ID = "gpt-5.6-terra";

export const CHAT_MODELS: readonly ChatModel[] = [
  {
    id: "gpt-5.6-luna",
    provider: "openai",
    label: "GPT-5.6 Luna",
    reasoning: true,
    contextWindow: 1_050_000,
    llmProviderId: OPENAI_LLM_PROVIDER_ID,
  },
  {
    id: "gpt-5.6-terra",
    provider: "openai",
    label: "GPT-5.6 Terra",
    reasoning: true,
    contextWindow: 1_050_000,
    llmProviderId: OPENAI_LLM_PROVIDER_ID,
  },
  {
    id: "gpt-5.6-sol",
    provider: "openai",
    label: "GPT-5.6 Sol",
    reasoning: true,
    contextWindow: 1_050_000,
    llmProviderId: OPENAI_LLM_PROVIDER_ID,
  },
  {
    id: "grok-4.6",
    provider: "xai",
    label: "Grok 4.6",
    reasoning: true,
    contextWindow: 500_000,
    llmProviderId: XAI_LLM_PROVIDER_ID,
  },
  {
    id: "grok-4-fast-reasoning",
    provider: "xai",
    label: "Grok 4 Fast Reasoning",
    reasoning: true,
    contextWindow: 2_000_000,
    llmProviderId: XAI_LLM_PROVIDER_ID,
  },
  {
    id: "venice-uncensored-1-2",
    provider: "venice",
    label: "Venice Uncensored 1.2",
    reasoning: false,
    contextWindow: 128_000,
    llmProviderId: VENICE_CHAT_PROVIDER_ID,
  },
  {
    id: "glm-5-3-flash-uncensored",
    provider: "venice",
    label: "GLM 5.3 Flash Uncensored",
    reasoning: true,
    contextWindow: 1_000_000,
    llmProviderId: VENICE_CHAT_PROVIDER_ID,
  },
  {
    id: "deepseek-v4-1-flash-uncensored",
    provider: "venice",
    label: "DeepSeek V4.1 Flash Uncensored",
    reasoning: true,
    contextWindow: 1_000_000,
    llmProviderId: VENICE_CHAT_PROVIDER_ID,
  },
  {
    id: "qwen-3-6-plus",
    provider: "venice",
    label: "Qwen 3.6 Plus",
    reasoning: true,
    contextWindow: 1_000_000,
    llmProviderId: VENICE_CHAT_PROVIDER_ID,
  },
];

export function isLocalChatModelId(id: string | undefined | null): boolean {
  return !!id?.trim().startsWith(LOCAL_CHAT_MODEL_PREFIX);
}

export function localChatModelId(runtimeModelId: string): string {
  return `${LOCAL_CHAT_MODEL_PREFIX}${runtimeModelId.trim()}`;
}

/** Catalog entry for a model served by the Intelligence Box daemon. */
export function localChatModel(runtimeModelId: string, contextWindow = 32_768): ChatModel {
  const name = runtimeModelId.trim();
  return {
    id: localChatModelId(name),
    provider: "local",
    label: name,
    reasoning: false,
    contextWindow,
    llmProviderId: LOCAL_LLM_PROVIDER_ID,
  };
}

export function chatModelsFor(provider: Exclude<ChatModelProvider, "local">): ChatModel[] {
  return CHAT_MODELS.filter((model) => model.provider === provider);
}

export function chatModelById(id: string | undefined | null): ChatModel | undefined {
  const trimmed = id?.trim();
  if (!trimmed) return undefined;
  if (isLocalChatModelId(trimmed)) return localChatModel(trimmed.slice(LOCAL_CHAT_MODEL_PREFIX.length));
  return CHAT_MODELS.find((model) => model.id === trimmed);
}

export function resolveChatModelId(id: string | undefined | null): string {
  const trimmed = id?.trim();
  if (trimmed && isLocalChatModelId(trimmed)) return trimmed;
  return chatModelById(trimmed)?.id ?? DEFAULT_CHAT_MODEL_ID;
}

export function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    const compact = Number.isInteger(millions) ? String(millions) : millions.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
    return `${compact}M`;
  }
  if (tokens >= 1_000) {
    const thousands = tokens / 1_000;
    const compact = Number.isInteger(thousands)
      ? String(thousands)
      : thousands.toFixed(1).replace(/\.0$/, "");
    return `${compact}K`;
  }
  return String(tokens);
}

export function formatChatModelOption(model: ChatModel): string {
  const kind = model.reasoning ? "reasoning" : "standard";
  return `${model.label} (${kind}, ${formatContextWindow(model.contextWindow)})`;
}

/** Prefer the adapter that owns the selected model, then the rest of the failover list. */
export function orderLlmProviders(ordered: readonly string[], preferredId?: string): string[] {
  if (!preferredId || !ordered.includes(preferredId)) return [...ordered];
  return [preferredId, ...ordered.filter((id) => id !== preferredId)];
}

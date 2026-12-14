import type {
  LLMProvider,
  LlmGenerateRequest,
  LlmModelPreset,
  LlmReasoningEffort,
  LlmStreamChunk,
  ProviderFailureClass,
  ProviderHealth,
  ProviderManifest,
} from "@alfred/contracts";
import { chatModelById } from "@alfred/contracts";
import OpenAI from "openai";

export const VENICE_LLM_PROVIDER_ID = "llm.venice";

/** Default chat model. Override with the Providers setting or VENICE_MODEL. */
export const DEFAULT_VENICE_MODEL = "venice-uncensored-1-2";

export const VENICE_BASE_URL = "https://api.venice.ai/api/v1";

/**
 * Daily cap is a 24-hour epoch spend limit, not a per-minute token window.
 * Venice returns HTTP 402 and only this `error` string — there is no `code` field.
 * https://docs.venice.ai/api-reference/error-codes
 */
export const VENICE_DAILY_USD_SPEND_LIMIT =
  "API key USD spend limit exceeded. Your account may still have USD balance, but this API key has reached its configured USD spending limit.";

export const VENICE_DAILY_DIEM_SPEND_LIMIT =
  "API key DIEM spend limit exceeded. Your account may still have DIEM balance, but this API key has reached its configured DIEM spending limit.";

export const VENICE_INSUFFICIENT_BALANCE =
  "Insufficient USD or Diem balance to complete request. Visit https://venice.ai/settings/api to add credits.";

export interface VeniceLlmOptions {
  apiKey: string;
  model?: string;
  streamFactory?: (request: LlmGenerateRequest) => AsyncIterable<LlmStreamChunk>;
}

const PRESET_EFFORT: Record<LlmModelPreset, LlmReasoningEffort> = {
  instant: "none",
  conversational: "none",
  deliberate: "low",
};

export function veniceApiKey(): string | undefined {
  return process.env.VENICE_API_KEY?.trim() || undefined;
}

/** True when Venice has hit the daily epoch cap or the account cannot pay for the request. */
export function isVeniceOutOfDailyTokens(message: string, status?: number): boolean {
  if (
    message.includes(VENICE_DAILY_USD_SPEND_LIMIT) ||
    message.includes(VENICE_DAILY_DIEM_SPEND_LIMIT) ||
    message.includes(VENICE_INSUFFICIENT_BALANCE)
  ) {
    return true;
  }
  return status === 402 && /spend limit exceeded|insufficient usd or diem balance/i.test(message);
}

export function classifyVeniceFailure(message: string, status?: number): ProviderFailureClass {
  if (isVeniceOutOfDailyTokens(message, status)) return "unavailable";
  if (status === 429 || /rate.?limit|429/i.test(message)) return "rate_limit";
  if (status === 401 || status === 403 || /auth|api.?key|401|403/i.test(message)) return "auth";
  if (/timeout|ETIMEDOUT|AbortError/i.test(message)) return "timeout_total";
  if (/ECONNREFUSED|ENOTFOUND|network|fetch failed/i.test(message)) return "connection";
  if (status != null && status >= 500) return "upstream_5xx";
  return "upstream_5xx";
}

/**
 * Venice chat-completions adapter. The API is OpenAI-compatible at api.venice.ai.
 * A daily spend-limit 402 is classified as unavailable so sticky failover can move
 * to the secondary provider (Grok or OpenAI).
 */
export class VeniceLLMProvider implements LLMProvider {
  readonly manifest: ProviderManifest = {
    id: VENICE_LLM_PROVIDER_ID,
    displayName: "Venice",
    kind: "llm",
    version: "0.1.0",
    capabilities: ["chat", "streaming", "function_calling"],
  };

  private readonly client: OpenAI;
  private readonly model: string;

  constructor(private readonly options: VeniceLlmOptions) {
    this.client = new OpenAI({
      apiKey: options.apiKey,
      baseURL: VENICE_BASE_URL,
    });
    this.model =
      options.model?.trim() || process.env.VENICE_MODEL?.trim() || DEFAULT_VENICE_MODEL;
  }

  async healthCheck(): Promise<ProviderHealth> {
    if (!this.options.apiKey) {
      return {
        providerId: this.manifest.id,
        status: "unhealthy",
        checkedAt: new Date().toISOString(),
        failureClass: "auth",
        message: "VENICE_API_KEY missing",
      };
    }
    return {
      providerId: this.manifest.id,
      status: "healthy",
      checkedAt: new Date().toISOString(),
    };
  }

  async *generateStream(request: LlmGenerateRequest): AsyncIterable<LlmStreamChunk> {
    if (this.options.streamFactory) {
      yield* this.options.streamFactory(request);
      return;
    }

    const preset = request.modelPreset ?? "conversational";
    const effort = request.reasoningEffort ?? PRESET_EFFORT[preset];
    const catalog = chatModelById(request.model);
    const model = catalog?.provider === "venice" ? catalog.id : this.model;

    try {
      const tools = request.tools?.map((tool) => ({
        type: "function" as const,
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters ?? { type: "object", properties: {} },
        },
      }));
      const body: Record<string, unknown> = {
        model,
        messages: toChatMessages(request),
        stream: true,
        ...(tools?.length ? { tools } : {}),
      };
      if (effort && effort !== "none") body.reasoning_effort = effort;

      const stream = (await this.client.chat.completions.create(
        body as unknown as Parameters<typeof this.client.chat.completions.create>[0],
        { signal: request.signal },
      )) as unknown as AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk>;

      const toolAcc = new Map<number, { name: string; args: string }>();
      for await (const event of stream) {
        if (request.signal?.aborted) {
          yield { type: "error", error: "aborted", failureClass: "unknown" };
          return;
        }
        const choice = event.choices?.[0];
        const delta = choice?.delta;
        if (delta?.content) yield { type: "token", text: delta.content };
        if (delta?.tool_calls) {
          for (const call of delta.tool_calls) {
            const index = call.index ?? 0;
            const current = toolAcc.get(index) ?? { name: "", args: "" };
            if (call.function?.name) current.name += call.function.name;
            if (call.function?.arguments) current.args += call.function.arguments;
            toolAcc.set(index, current);
          }
        }
        if (choice?.finish_reason === "tool_calls" || choice?.finish_reason === "stop") {
          for (const call of toolAcc.values()) {
            if (!call.name) continue;
            let toolArgs: Record<string, unknown> = {};
            try {
              toolArgs = call.args ? (JSON.parse(call.args) as Record<string, unknown>) : {};
            } catch {
              toolArgs = { raw: call.args };
            }
            yield { type: "tool_call", toolName: call.name, toolArgs };
          }
          toolAcc.clear();
        }
      }
      yield { type: "done" };
    } catch (err) {
      const status = err instanceof OpenAI.APIError ? err.status : undefined;
      const message = err instanceof Error ? err.message : String(err);
      yield { type: "error", error: message, failureClass: classifyVeniceFailure(message, status) };
    }
  }
}

function toChatMessages(
  request: LlmGenerateRequest,
): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
  let lastUserIndex = -1;
  for (let i = 0; i < request.messages.length; i++) {
    if (request.messages[i]?.role === "user") lastUserIndex = i;
  }
  const images = (request.imageDataUrls ?? []).filter(Boolean);
  return request.messages.map((message, index) => {
    if (message.role === "tool") return { role: "user" as const, content: message.content };
    if (message.role === "user" && index === lastUserIndex && images.length > 0) {
      return {
        role: "user" as const,
        content: [
          { type: "text" as const, text: message.content },
          ...images.map((url) => ({ type: "image_url" as const, image_url: { url } })),
        ],
      };
    }
    if (message.role === "assistant") return { role: "assistant" as const, content: message.content };
    if (message.role === "system") return { role: "system" as const, content: message.content };
    return { role: "user" as const, content: message.content };
  });
}

/**
 * LLMProvider for a llama.cpp server behind the desktop Intelligence proxy.
 * Streams OpenAI chat-completions SSE, and accepts a single JSON body when
 * the workstation is only reachable through the outbound command channel.
 */
import type {
  LLMProvider,
  LlmGenerateRequest,
  LlmStreamChunk,
  ProviderHealth,
  ProviderManifest,
} from "@alfred/contracts";
import { LOCAL_LLM_PROVIDER_ID, isLocalChatModelId } from "@alfred/contracts";
import { readInferenceConfig } from "@alfred/core";
import { LocalModelUnavailable } from "./chat.js";

export const LOCAL_LLAMA_PROVIDER_ID = LOCAL_LLM_PROVIDER_ID;

type ToolAccumulator = { name: string; args: string };

export function thinkingArgs(model: string): { enable_thinking: boolean; reasoning_effort?: string } {
  if (/27b/i.test(model)) return { enable_thinking: true, reasoning_effort: "medium" };
  return { enable_thinking: false };
}

/** Drop Qwen-style think blocks so Alfred speaks the answer, not the scratch work. */
export function stripThink(state: { inside: boolean }, chunk: string): string {
  let out = "";
  let rest = chunk;
  while (rest) {
    if (state.inside) {
      const end = rest.indexOf("</think>");
      if (end < 0) return out;
      rest = rest.slice(end + "</think>".length);
      state.inside = false;
      continue;
    }
    const start = rest.indexOf("<think>");
    if (start < 0) return out + rest;
    out += rest.slice(0, start);
    rest = rest.slice(start + "<think>".length);
    state.inside = true;
  }
  return out;
}

function resolveModel(requested: string | undefined): string {
  const cfg = readInferenceConfig();
  if (requested && isLocalChatModelId(requested)) {
    return requested.slice("local:".length);
  }
  if (cfg.model) return cfg.model.replace(/^local:/, "");
  if (requested && !requested.startsWith("gpt-") && !requested.startsWith("grok-")) return requested;
  throw new LocalModelUnavailable();
}

function toolChunk(tools: Map<number, ToolAccumulator>): LlmStreamChunk | undefined {
  const first = [...tools.values()].find((tool) => tool.name);
  if (!first) return undefined;
  let toolArgs: Record<string, unknown> = {};
  if (first.args.trim()) {
    try {
      toolArgs = JSON.parse(first.args) as Record<string, unknown>;
    } catch {
      toolArgs = { raw: first.args };
    }
  }
  return { type: "tool_call", toolName: first.name, toolArgs };
}

async function* readSse(body: ReadableStream<Uint8Array>): AsyncIterable<LlmStreamChunk> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const tools = new Map<number, ToolAccumulator>();
  const think = { inside: false };
  const take = (chunk: string) => {
    const events: LlmStreamChunk[] = [];
    const lines = chunk.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const data = trimmed.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      let json: {
        choices?: Array<{
          delta?: {
            content?: string;
            tool_calls?: Array<{ index?: number; function?: { name?: string; arguments?: string } }>;
          };
          message?: {
            content?: string;
            tool_calls?: Array<{ function?: { name?: string; arguments?: string } }>;
          };
        }>;
      };
      try {
        json = JSON.parse(data) as typeof json;
      } catch {
        continue;
      }
      const choice = json.choices?.[0];
      const text = stripThink(think, choice?.delta?.content ?? "");
      if (text) events.push({ type: "token", text });
      for (const call of choice?.delta?.tool_calls ?? []) {
        const index = call.index ?? 0;
        const current = tools.get(index) ?? { name: "", args: "" };
        if (call.function?.name) current.name = call.function.name;
        if (call.function?.arguments) current.args += call.function.arguments;
        tools.set(index, current);
      }
    }
    return events;
  };
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    for (const event of take(buffer + decoder.decode(value, { stream: true }))) yield event;
  }
  if (buffer.trim()) {
    for (const event of take(`${buffer}\n`)) yield event;
  }
  const call = toolChunk(tools);
  if (call) yield call;
}

function chunksFromJson(payload: {
  choices?: Array<{
    message?: {
      content?: string;
      tool_calls?: Array<{ function?: { name?: string; arguments?: string } }>;
    };
  }>;
  error?: { message?: string };
}): LlmStreamChunk[] {
  const message = payload.choices?.[0]?.message;
  const events: LlmStreamChunk[] = [];
  if (message?.content) {
    const text = stripThink({ inside: false }, message.content);
    if (text) events.push({ type: "token", text });
  }
  const call = message?.tool_calls?.[0]?.function;
  if (call?.name) {
    let toolArgs: Record<string, unknown> = {};
    try {
      toolArgs = call.arguments ? (JSON.parse(call.arguments) as Record<string, unknown>) : {};
    } catch {
      toolArgs = {};
    }
    events.push({ type: "tool_call", toolName: call.name, toolArgs });
  }
  return events;
}

export class LocalLlamaLLMProvider implements LLMProvider {
  readonly manifest: ProviderManifest = {
    id: LOCAL_LLAMA_PROVIDER_ID,
    displayName: "Local model (Intelligence Box)",
    kind: "llm",
    version: "0.1.0",
    capabilities: ["chat", "streaming", "function_calling"],
  };

  async healthCheck(): Promise<ProviderHealth> {
    const cfg = readInferenceConfig();
    if (!cfg.baseUrl || !cfg.model) {
      return {
        providerId: this.manifest.id,
        status: "unhealthy",
        checkedAt: new Date().toISOString(),
        failureClass: "unavailable",
        message: "No local model is running",
      };
    }
    return {
      providerId: this.manifest.id,
      status: "healthy",
      checkedAt: new Date().toISOString(),
    };
  }

  async *generateStream(request: LlmGenerateRequest): AsyncIterable<LlmStreamChunk> {
    let model = "";
    try {
      model = resolveModel(request.model);
    } catch (err) {
      yield {
        type: "error",
        error: err instanceof Error ? err.message : String(err),
        failureClass: "unavailable",
      };
      return;
    }
    const cfg = readInferenceConfig();
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (cfg.token) headers.authorization = `Bearer ${cfg.token}`;
    const messages = request.messages.map((message, index) => {
      const images = index === request.messages.length - 1 ? (request.imageDataUrls ?? []) : [];
      if (!images.length || message.role !== "user") {
        return { role: message.role, content: message.content };
      }
      return {
        role: "user",
        content: [
          { type: "text", text: message.content },
          ...images.map((url) => ({ type: "image_url", image_url: { url } })),
        ],
      };
    });
    try {
      const res = await fetch(`${cfg.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          messages,
          stream: true,
          temperature: 0.4,
          chat_template_kwargs: thinkingArgs(model),
          ...(request.tools?.length
            ? {
                tools: request.tools.map((tool) => ({
                  type: "function",
                  function: {
                    name: tool.name,
                    description: tool.description,
                    parameters: tool.parameters ?? { type: "object", properties: {} },
                  },
                })),
              }
            : {}),
        }),
        signal: request.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        let message = text.slice(0, 400);
        try {
          const parsed = JSON.parse(text) as { error?: { message?: string } };
          if (parsed.error?.message) message = parsed.error.message;
        } catch {
          /* raw body */
        }
        yield { type: "error", error: message || `Local model failed (${res.status})`, failureClass: "upstream_5xx" };
        return;
      }
      const type = res.headers.get("content-type") ?? "";
      if (type.includes("text/event-stream") && res.body) {
        yield* readSse(res.body);
      } else {
        const payload = (await res.json()) as Parameters<typeof chunksFromJson>[0];
        if (payload.error?.message) {
          yield { type: "error", error: payload.error.message, failureClass: "upstream_5xx" };
          return;
        }
        for (const chunk of chunksFromJson(payload)) yield chunk;
      }
      yield { type: "done" };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const aborted = request.signal?.aborted || /abort/i.test(message);
      yield {
        type: "error",
        error: aborted ? "aborted" : message,
        failureClass: aborted ? "unknown" : "connection",
      };
    }
  }
}

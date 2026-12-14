/**
 * One OpenAI-compatible chat call against the desktop's local proxy.
 * Background jobs (notes, memory, medicine, briefing) use this when
 * local-only mode is on, instead of keeping their own cloud clients.
 */
import { isLocalOnly, readInferenceConfig } from "@alfred/core";

export class LocalModelUnavailable extends Error {
  constructor(message = "No local model is running. Start one from Intelligence Box.") {
    super(message);
    this.name = "LocalModelUnavailable";
  }
}

export type ChatMessage = { role: string; content: unknown };

function endpoint(): { url: string; token: string; model: string } {
  const cfg = readInferenceConfig();
  if (!cfg.baseUrl) throw new LocalModelUnavailable();
  return {
    url: `${cfg.baseUrl.replace(/\/$/, "")}/chat/completions`,
    token: cfg.token,
    model: cfg.model || "local",
  };
}

export function messageText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (!part || typeof part !== "object") return "";
      const record = part as { text?: unknown; content?: unknown };
      return typeof record.text === "string" ? record.text : "";
    })
    .filter(Boolean)
    .join("\n")
    .trim();
}

export async function completeChatText(opts: {
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  json?: boolean;
  timeoutMs?: number;
  model?: string;
}): Promise<string> {
  const target = endpoint();
  const model = opts.model?.replace(/^local:/, "") || target.model;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (target.token) headers.authorization = `Bearer ${target.token}`;
  const res = await fetch(target.url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      temperature: opts.temperature ?? 0.2,
      messages: opts.messages,
      stream: false,
      ...(opts.maxTokens ? { max_tokens: opts.maxTokens } : {}),
      ...(opts.json ? { response_format: { type: "json_object" } } : {}),
    }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 120_000),
  });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: { message?: string };
    choices?: Array<{ message?: { content?: string } }>;
  };
  if (!res.ok) {
    throw new LocalModelUnavailable(payload.error?.message || `Local model failed (${res.status})`);
  }
  const text = payload.choices?.[0]?.message?.content?.trim();
  if (!text) throw new LocalModelUnavailable("Local model returned an empty response");
  return text;
}

/**
 * When local-only is on, run the prompt locally.
 * Returns undefined in cloud mode so the caller keeps its existing provider.
 */
export async function completeChatIfLocal(
  opts: Parameters<typeof completeChatText>[0],
): Promise<string | undefined> {
  if (!isLocalOnly()) return undefined;
  return completeChatText(opts);
}

/** Bag-of-words vectors so memory layout still builds with no embedding model. */
export function hashEmbedTexts(texts: string[], dimensions = 256): number[][] {
  return texts.map((text) => {
    const out = new Array<number>(dimensions).fill(0);
    const tokens = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    for (const token of tokens) {
      let hash = 2166136261;
      for (let i = 0; i < token.length; i++) {
        hash ^= token.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
      const index = Math.abs(hash) % dimensions;
      out[index] = (out[index] ?? 0) + 1;
    }
    const norm = Math.sqrt(out.reduce((sum, value) => sum + value * value, 0)) || 1;
    return out.map((value) => value / norm);
  });
}

export async function localEmbedTexts(texts: string[]): Promise<number[][]> {
  const cfg = readInferenceConfig();
  if (!cfg.baseUrl) return hashEmbedTexts(texts);
  try {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (cfg.token) headers.authorization = `Bearer ${cfg.token}`;
    const res = await fetch(`${cfg.baseUrl.replace(/\/$/, "")}/embeddings`, {
      method: "POST",
      headers,
      body: JSON.stringify({ model: cfg.model || "local", input: texts }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) return hashEmbedTexts(texts);
    const json = (await res.json()) as { data?: Array<{ index: number; embedding: number[] }> };
    const rows = json.data ?? [];
    if (rows.length !== texts.length) return hashEmbedTexts(texts);
    const out: number[][] = new Array(texts.length);
    for (const row of rows) out[row.index] = row.embedding;
    if (out.some((row) => !row?.length)) return hashEmbedTexts(texts);
    return out;
  } catch {
    return hashEmbedTexts(texts);
  }
}

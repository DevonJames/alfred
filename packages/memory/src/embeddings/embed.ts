/**
 * Embed passages and queries. OpenAI is the default. xAI uses a separate vector space.
 */

import { isLocalOnly } from "@alfred/core";
import { grokApiKey } from "../photo-analyze.js";
import {
  type EmbeddingProviderId,
  readEmbeddingChoice,
} from "./choice.js";
import {
  openaiEmbedTexts,
  type EmbedBatchProgress,
} from "./openai-embeddings.js";

export const XAI_EMBEDDING_MODEL = "v1";

function prefixFor(provider: EmbeddingProviderId, role: "query" | "passage", text: string): string {
  const body = text.trim() ? text.slice(0, 30_000) : ".";
  if (provider !== "xai") return body;
  return `${role}: ${body}`;
}

async function xaiEmbedTexts(
  texts: string[],
  opts?: { apiKey?: string; model?: string; onProgress?: (p: EmbedBatchProgress) => void | Promise<void> },
): Promise<number[][]> {
  const apiKey = opts?.apiKey ?? grokApiKey();
  if (!apiKey) throw new Error("XAI_API_KEY or GROK_API_KEY is required for xAI embeddings");
  const model = opts?.model ?? XAI_EMBEDDING_MODEL;
  const res = await fetch("https://api.x.ai/v1/embeddings", {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ model, input: texts, encoding_format: "float" }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`xAI embeddings failed (${res.status}): ${body.slice(0, 400)}`);
  }
  const json = (await res.json()) as {
    data?: Array<{ index: number; embedding: number[] }>;
  };
  const rows = json.data ?? [];
  if (rows.length !== texts.length) {
    throw new Error(`xAI embeddings returned ${rows.length} vectors for ${texts.length} inputs`);
  }
  const out: number[][] = new Array(texts.length);
  for (const row of rows) out[row.index] = row.embedding;
  await opts?.onProgress?.({
    phase: "embed",
    label: `Embedding ${texts.length}/${texts.length}`,
    current: texts.length,
    total: texts.length,
    percent: 100,
  });
  return out;
}

/**
 * Embed texts with the active provider. Local-only privacy uses the on-device model
 * for either choice, and those vectors are stored as provider "local".
 */
export async function embedTexts(
  texts: string[],
  opts: {
    provider: EmbeddingProviderId;
    role: "query" | "passage";
    onProgress?: (p: EmbedBatchProgress) => void | Promise<void>;
  },
): Promise<{ vectors: number[][]; provider: EmbeddingProviderId | "local"; model: string }> {
  if (!texts.length) return { vectors: [], provider: opts.provider, model: "" };
  if (isLocalOnly()) {
    const { localEmbedTexts } = await import("@alfred/provider-local");
    const vectors = await localEmbedTexts(texts);
    return { vectors, provider: "local", model: "local" };
  }
  const input = texts.map((text) => prefixFor(opts.provider, opts.role, text));
  if (opts.provider === "xai") {
    const vectors = await xaiEmbedTexts(input, { onProgress: opts.onProgress });
    return { vectors, provider: "xai", model: XAI_EMBEDDING_MODEL };
  }
  const vectors = await openaiEmbedTexts(input, { onProgress: opts.onProgress });
  const { embeddingModelFromEnv } = await import("./openai-embeddings.js");
  return { vectors, provider: "openai", model: embeddingModelFromEnv() };
}

export async function embedPassage(
  rootDir: string,
  text: string,
): Promise<{ embedding: number[]; provider: EmbeddingProviderId | "local"; model: string } | null> {
  try {
    const provider = await readEmbeddingChoice(rootDir);
    const result = await embedTexts([text], { provider, role: "passage" });
    const embedding = result.vectors[0];
    if (!embedding?.length) return null;
    return { embedding, provider: result.provider, model: result.model };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!/API_KEY is required|required for xAI/.test(message)) {
      console.warn("[memory] passage embed skipped:", message);
    }
    return null;
  }
}

export async function embedQuery(
  rootDir: string,
  text: string,
): Promise<{ embedding: number[]; provider: EmbeddingProviderId | "local" } | null> {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const provider = await readEmbeddingChoice(rootDir);
    const result = await embedTexts([trimmed], { provider, role: "query" });
    const embedding = result.vectors[0];
    if (!embedding?.length) return null;
    return { embedding, provider: result.provider };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!/API_KEY is required|required for xAI/.test(message)) {
      console.warn("[memory] query embed skipped:", message);
    }
    return null;
  }
}

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export type EmbeddingProviderId = "openai" | "xai";

export const DEFAULT_EMBEDDING_PROVIDER: EmbeddingProviderId = "openai";

const FILE_NAME = "embedding-provider.json";

export function normalizeEmbeddingProvider(value: unknown): EmbeddingProviderId {
  if (value === "xai" || value === "grok") return "xai";
  return "openai";
}

export function embeddingProviderLabel(provider: EmbeddingProviderId): string {
  return provider === "xai" ? "xAI" : "OpenAI";
}

/**
 * What a switch throws away: vectors from the previous model cannot be compared
 * with vectors from the next one. Graph and full-text search are unaffected.
 */
export function embeddingSwitchWarning(
  from: EmbeddingProviderId,
  to: EmbeddingProviderId,
): string {
  const previous = embeddingProviderLabel(from);
  const next = embeddingProviderLabel(to);
  return `Switching from ${previous} to ${next} stops search from using the ${previous} vectors already stored. Those numbers stay on disk, and full-text search and the graph keep working. Alfred embeds passages again with ${next} before the vector leg can use them.`;
}

export function embeddingChoicePath(rootDir: string): string {
  return path.join(rootDir, FILE_NAME);
}

export async function readEmbeddingChoice(rootDir: string): Promise<EmbeddingProviderId> {
  try {
    const raw = await readFile(embeddingChoicePath(rootDir), "utf8");
    const parsed = JSON.parse(raw) as { provider?: unknown };
    return normalizeEmbeddingProvider(parsed.provider);
  } catch {
    return DEFAULT_EMBEDDING_PROVIDER;
  }
}

export async function writeEmbeddingChoice(
  rootDir: string,
  provider: EmbeddingProviderId,
): Promise<void> {
  await mkdir(rootDir, { recursive: true });
  const body = {
    provider,
    updatedAt: new Date().toISOString(),
  };
  await writeFile(embeddingChoicePath(rootDir), `${JSON.stringify(body, null, 2)}\n`, "utf8");
}

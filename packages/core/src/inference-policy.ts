/**
 * Where Alfred sends model work.
 *
 * Cloud mode keeps today's providers and also allows a chat selection of
 * `local:…`. Local mode is absolute: every provider list collapses to the
 * on-box model, and callers must not fall through to OpenAI or xAI.
 *
 * The desktop writes `inference.json`. Voice and other processes read it.
 * Tests skip the file unless ALFRED_INFERENCE_PATH is set, so a developer's
 * saved mode cannot change the suite.
 */
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { LOCAL_LLM_PROVIDER_ID, orderLlmProviders } from "@alfred/contracts";

export type InferenceMode = "cloud" | "local";

export type InferenceConfig = {
  mode: InferenceMode;
  /** OpenAI-compatible base, including `/v1`. Empty until a model is published. */
  baseUrl: string;
  /** Runtime model id, without the `local:` chat prefix. */
  model: string;
  token: string;
  forcedByPrivacy: boolean;
};

export const CLOUD_INFERENCE: InferenceConfig = {
  mode: "cloud",
  baseUrl: "",
  model: "",
  token: "",
  forcedByPrivacy: false,
};

let override: InferenceConfig | null = null;

export function useInferenceConfig(config: InferenceConfig | null): void {
  override = config;
}

export function inferenceConfigPath(): string {
  const explicit = process.env.ALFRED_INFERENCE_PATH?.trim();
  if (explicit) return resolve(explicit);
  const fromEnv = process.env.ALFRED_DATA_ROOT?.trim();
  const root = fromEnv
    ? resolve(fromEnv)
    : process.cwd().includes(`${sep}apps${sep}`)
      ? resolve(process.cwd(), "../../data")
      : resolve(process.cwd(), "data");
  return resolve(root, "desktop-client", "inference.json");
}

function normalize(parsed: Partial<InferenceConfig> | null): InferenceConfig {
  return {
    mode: parsed?.mode === "local" ? "local" : "cloud",
    baseUrl: typeof parsed?.baseUrl === "string" ? parsed.baseUrl.replace(/\/$/, "") : "",
    model: typeof parsed?.model === "string" ? parsed.model.trim() : "",
    token: typeof parsed?.token === "string" ? parsed.token : "",
    forcedByPrivacy: parsed?.forcedByPrivacy === true,
  };
}

export function readInferenceConfig(): InferenceConfig {
  if (override) return override;
  if (process.env.VITEST && !process.env.ALFRED_INFERENCE_PATH?.trim()) return { ...CLOUD_INFERENCE };
  return readInferenceConfigSync();
}

function readInferenceConfigSync(): InferenceConfig {
  try {
    const raw = readFileSync(inferenceConfigPath(), "utf8");
    return normalize(JSON.parse(raw) as Partial<InferenceConfig>);
  } catch {
    return { ...CLOUD_INFERENCE };
  }
}

export async function writeInferenceConfig(next: InferenceConfig): Promise<void> {
  const path = inferenceConfigPath();
  await mkdir(dirname(path), { recursive: true });
  const body = normalize(next);
  await writeFile(path, `${JSON.stringify(body, null, 2)}\n`, "utf8");
  if (override) override = body;
}

export function isLocalOnly(): boolean {
  return readInferenceConfig().mode === "local";
}

/**
 * Prefer the chat selection, then drop cloud providers when local-only is on.
 * The local provider is inserted when the list does not already contain it,
 * so a session built before a model was installed still has somewhere to go.
 */
export function selectLlmProviderIds(ordered: readonly string[], preferredId?: string): string[] {
  const ranked = orderLlmProviders(ordered, preferredId);
  if (!isLocalOnly()) {
    if (ranked.includes(LOCAL_LLM_PROVIDER_ID)) return ranked;
    return ranked;
  }
  return [LOCAL_LLM_PROVIDER_ID];
}

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  OPENAI_LLM_PROVIDER_ID,
  VENICE_CHAT_PROVIDER_ID,
  XAI_LLM_PROVIDER_ID,
  chatModelById,
} from "@alfred/contracts";

export type CloudLlmProvider = "venice" | "openai" | "xai";

export interface LlmProviderSlot {
  provider: CloudLlmProvider;
  model: string;
  providerId: string;
}

export function cloudLlmProviderId(provider: CloudLlmProvider): string {
  if (provider === "venice") return VENICE_CHAT_PROVIDER_ID;
  if (provider === "xai") return XAI_LLM_PROVIDER_ID;
  return OPENAI_LLM_PROVIDER_ID;
}

export function defaultCloudModel(provider: CloudLlmProvider): string {
  if (provider === "venice") return "venice-uncensored-1-2";
  if (provider === "xai") return "grok-4.6";
  return "gpt-5.6-terra";
}

export function normalizeCloudProvider(value: unknown, fallback: CloudLlmProvider): CloudLlmProvider {
  return value === "venice" || value === "openai" || value === "xai" ? value : fallback;
}

export function normalizeCloudModel(provider: CloudLlmProvider, model: unknown): string {
  const catalog = chatModelById(typeof model === "string" ? model : "");
  return catalog?.provider === provider ? catalog.id : defaultCloudModel(provider);
}

export interface StoredLlmProviderPrefs {
  primary: { provider: CloudLlmProvider; model: string };
  secondary: { provider: CloudLlmProvider; model: string };
}

export function desktopSettingsPath(): string {
  const override = process.env.ALFRED_DESKTOP_SETTINGS_PATH?.trim();
  if (override) return resolve(override);
  const root = process.env.ALFRED_DATA_ROOT?.trim();
  if (root) return resolve(root, "desktop-client", "settings.json");
  return resolve(process.cwd(), "../../data/desktop-client/settings.json");
}

export async function loadStoredLlmProviderPrefs(): Promise<StoredLlmProviderPrefs> {
  try {
    const raw = JSON.parse(await readFile(desktopSettingsPath(), "utf8")) as {
      llmPrimaryProvider?: unknown;
      llmPrimaryModel?: unknown;
      llmSecondaryProvider?: unknown;
      llmSecondaryModel?: unknown;
    };
    const primaryProvider = normalizeCloudProvider(raw.llmPrimaryProvider, "venice");
    const secondaryProvider = normalizeCloudProvider(raw.llmSecondaryProvider, "xai");
    return {
      primary: { provider: primaryProvider, model: normalizeCloudModel(primaryProvider, raw.llmPrimaryModel) },
      secondary: {
        provider: secondaryProvider,
        model: normalizeCloudModel(secondaryProvider, raw.llmSecondaryModel),
      },
    };
  } catch {
    return {
      primary: { provider: "venice", model: defaultCloudModel("venice") },
      secondary: { provider: "xai", model: defaultCloudModel("xai") },
    };
  }
}

/** Primary first, then secondary, skipping a provider that is already listed or has no API key. */
export function orderedCloudLlmSlots(
  primary: { provider: CloudLlmProvider; model: string },
  secondary: { provider: CloudLlmProvider; model: string },
  keys: { venice?: string; openai?: string; xai?: string },
): LlmProviderSlot[] {
  const slots: LlmProviderSlot[] = [];
  for (const choice of [primary, secondary]) {
    const key =
      choice.provider === "venice" ? keys.venice : choice.provider === "xai" ? keys.xai : keys.openai;
    if (!key?.trim()) continue;
    const providerId = cloudLlmProviderId(choice.provider);
    if (slots.some((slot) => slot.providerId === providerId)) continue;
    slots.push({
      provider: choice.provider,
      model: normalizeCloudModel(choice.provider, choice.model),
      providerId,
    });
  }
  return slots;
}

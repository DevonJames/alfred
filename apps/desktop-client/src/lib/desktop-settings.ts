/**
 * Lightweight settings store for iOS Settings / privacy mode.
 */
import type { BrowserChannel } from "@alfred/browser";
import { parseBrowserChannel } from "@alfred/browser";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { normalizeCloudModel, normalizeCloudProvider } from "@alfred/core";
import { desktopDataFile } from "./data-root.js";

export type PrivacyMode = "local_only" | "private_hybrid" | "user_managed";
export type VoiceMode = "cascaded" | "unified";
export type ModelMode = "cloud" | "local";
export type InterfaceMode = "simple" | "advanced";
export type Appearance = "dark-tech" | "dark-basic";
export type CloudLlmProvider = "venice" | "openai" | "xai";

export interface ChatMemoryScope {
  projectId?: string;
  mode?: "global" | "none";
}

export interface DesktopSettingsFile {
  privacyMode: PrivacyMode;
  voiceMode: VoiceMode;
  browserChannel: BrowserChannel;
  /** Local sends every model call to Intelligence Box. Privacy local-only forces this on. */
  modelMode: ModelMode;
  /** Talk layout. Stored on disk because the Mac window's web view does not keep localStorage. */
  interfaceMode: InterfaceMode;
  /** Talk color scheme. Dark tech is the current stylized look. Dark basic is a plain chatbot. */
  appearance: Appearance;
  /** First chat model. Venice daily spend limits fall through to the secondary. */
  llmPrimaryProvider: CloudLlmProvider;
  llmPrimaryModel: string;
  llmSecondaryProvider: CloudLlmProvider;
  llmSecondaryModel: string;
  /** Talk bottom-bar memory scope. Missing means global search. */
  chatMemoryScope?: ChatMemoryScope;
}

const DEFAULTS: DesktopSettingsFile = {
  privacyMode: "private_hybrid",
  voiceMode: "cascaded",
  browserChannel: "chrome",
  modelMode: "cloud",
  interfaceMode: "simple",
  appearance: "dark-tech",
  llmPrimaryProvider: "venice",
  llmPrimaryModel: "venice-uncensored-1-2",
  llmSecondaryProvider: "xai",
  llmSecondaryModel: "grok-4.6",
};

const RANK: Record<PrivacyMode, number> = {
  local_only: 0,
  private_hybrid: 1,
  user_managed: 2,
};

function settingsPath(): string {
  const override = process.env.ALFRED_DESKTOP_SETTINGS_PATH;
  if (override) return resolve(override);
  return desktopDataFile("settings.json");
}

export async function loadDesktopSettings(): Promise<DesktopSettingsFile> {
  try {
    const raw = await readFile(settingsPath(), "utf8");
    const parsed = JSON.parse(raw) as Partial<DesktopSettingsFile>;
    return {
      privacyMode:
        parsed.privacyMode === "local_only" ||
        parsed.privacyMode === "private_hybrid" ||
        parsed.privacyMode === "user_managed"
          ? parsed.privacyMode
          : DEFAULTS.privacyMode,
      voiceMode: parsed.voiceMode === "unified" ? "unified" : "cascaded",
      browserChannel: parseBrowserChannel(parsed.browserChannel) ?? DEFAULTS.browserChannel,
      modelMode: parsed.modelMode === "local" ? "local" : "cloud",
      interfaceMode: parsed.interfaceMode === "advanced" ? "advanced" : "simple",
      appearance: parsed.appearance === "dark-basic" ? "dark-basic" : "dark-tech",
      llmPrimaryProvider: normalizeCloudProvider(parsed.llmPrimaryProvider, "venice"),
      llmPrimaryModel: normalizeCloudModel(
        normalizeCloudProvider(parsed.llmPrimaryProvider, "venice"),
        parsed.llmPrimaryModel,
      ),
      llmSecondaryProvider: normalizeCloudProvider(parsed.llmSecondaryProvider, "xai"),
      llmSecondaryModel: normalizeCloudModel(
        normalizeCloudProvider(parsed.llmSecondaryProvider, "xai"),
        parsed.llmSecondaryModel,
      ),
      chatMemoryScope: normalizeChatScope(parsed.chatMemoryScope),
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { ...DEFAULTS };
    throw err;
  }
}

export async function saveDesktopSettings(next: DesktopSettingsFile): Promise<void> {
  const path = settingsPath();
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(next, null, 2)}\n`, "utf8");
}

/** Phone may only tighten privacy (lower rank). Returns null if the patch is rejected. */
export function applyPrivacyTighten(
  current: PrivacyMode,
  requested: PrivacyMode,
): PrivacyMode | null {
  if (RANK[requested] > RANK[current]) return null;
  return requested;
}

export function privacyRank(mode: PrivacyMode): number {
  return RANK[mode];
}

export function normalizeChatScope(input: unknown): ChatMemoryScope {
  if (!input || typeof input !== "object") return { mode: "global" };
  const raw = input as { projectId?: unknown; mode?: unknown };
  const projectId = typeof raw.projectId === "string" ? raw.projectId.trim() : "";
  if (projectId) return { projectId };
  if (raw.mode === "none") return { mode: "none" };
  return { mode: "global" };
}

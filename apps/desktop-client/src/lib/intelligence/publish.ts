/**
 * Tell every Alfred process which model to use. The file is the contract
 * between this desktop, the voice worker, and background jobs.
 */
import { writeInferenceConfig, type InferenceMode } from "@alfred/core";
import { sidecarPort } from "../sidecar-mode.js";
import { loadDesktopSettings, type PrivacyMode } from "../desktop-settings.js";
import { daemonModels } from "./client.js";
import { loadIntelligenceStore } from "./store.js";

export function effectiveModelMode(privacyMode: PrivacyMode, modelMode: InferenceMode): InferenceMode {
  if (privacyMode === "local_only") return "local";
  return modelMode;
}

export async function publishInferenceConfig(): Promise<void> {
  const settings = await loadDesktopSettings();
  const store = await loadIntelligenceStore();
  const mode = effectiveModelMode(settings.privacyMode, settings.modelMode);
  let model = store.preferredModelId;
  if (mode === "local" || model) {
    try {
      const models = await daemonModels();
      const running = models.filter((item) => item.running);
      const preferred = running.find((item) => item.id === model) ?? running[0];
      model = preferred?.id ?? model;
    } catch {
      /* keep the saved id; the proxy will say when the workstation is down */
    }
  }
  const port = sidecarPort();
  await writeInferenceConfig({
    mode,
    baseUrl: `http://127.0.0.1:${port}/intelligence/v1`,
    model,
    token: "",
    forcedByPrivacy: settings.privacyMode === "local_only",
  });
}

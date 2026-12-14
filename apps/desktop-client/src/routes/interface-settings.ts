import { Hono } from "hono";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chatModelsFor } from "@alfred/contracts";
import { normalizeCloudModel, normalizeCloudProvider } from "@alfred/core";
import {
  loadDesktopSettings,
  saveDesktopSettings,
  type Appearance,
  type InterfaceMode,
} from "../lib/desktop-settings.js";

const uiDir = resolve(dirname(fileURLToPath(import.meta.url)), "../ui");

export const interfaceSettingsRouter = new Hono();

function interfaceMode(value: unknown): InterfaceMode {
  return value === "advanced" ? "advanced" : "simple";
}

function appearance(value: unknown): Appearance {
  return value === "dark-basic" ? "dark-basic" : "dark-tech";
}

interfaceSettingsRouter.get("/", async (c) => {
  const html = await readFile(resolve(uiDir, "interface-settings.html"), "utf8");
  return c.html(html);
});

interfaceSettingsRouter.get("/mode", async (c) => {
  const settings = await loadDesktopSettings();
  return c.json({ mode: settings.interfaceMode });
});

interfaceSettingsRouter.put("/mode", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { mode?: unknown };
  const mode = interfaceMode(body.mode);
  const current = await loadDesktopSettings();
  await saveDesktopSettings({ ...current, interfaceMode: mode });
  return c.json({ mode });
});

interfaceSettingsRouter.get("/appearance", async (c) => {
  const settings = await loadDesktopSettings();
  return c.json({ appearance: settings.appearance });
});

interfaceSettingsRouter.put("/appearance", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { appearance?: unknown };
  const next = appearance(body.appearance);
  const current = await loadDesktopSettings();
  await saveDesktopSettings({ ...current, appearance: next });
  return c.json({ appearance: next });
});

function modelOptions(provider: "venice" | "openai" | "xai") {
  return chatModelsFor(provider).map((model) => ({ id: model.id, label: model.label }));
}

interfaceSettingsRouter.get("/providers", async (c) => {
  const settings = await loadDesktopSettings();
  return c.json({
    primary: { provider: settings.llmPrimaryProvider, model: settings.llmPrimaryModel },
    secondary: { provider: settings.llmSecondaryProvider, model: settings.llmSecondaryModel },
    models: {
      venice: modelOptions("venice"),
      openai: modelOptions("openai"),
      xai: modelOptions("xai"),
    },
  });
});

interfaceSettingsRouter.put("/providers", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    primary?: { provider?: unknown; model?: unknown };
    secondary?: { provider?: unknown; model?: unknown };
  };
  const primaryProvider = normalizeCloudProvider(body.primary?.provider, "venice");
  const secondaryProvider = normalizeCloudProvider(body.secondary?.provider, "xai");
  const next = {
    llmPrimaryProvider: primaryProvider,
    llmPrimaryModel: normalizeCloudModel(primaryProvider, body.primary?.model),
    llmSecondaryProvider: secondaryProvider,
    llmSecondaryModel: normalizeCloudModel(secondaryProvider, body.secondary?.model),
  };
  const current = await loadDesktopSettings();
  await saveDesktopSettings({ ...current, ...next });
  return c.json({
    primary: { provider: next.llmPrimaryProvider, model: next.llmPrimaryModel },
    secondary: { provider: next.llmSecondaryProvider, model: next.llmSecondaryModel },
  });
});

import { Hono } from "hono";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isLocalOnly } from "@alfred/core";
import { pendingGptLivePreview, previewGptLiveVoice } from "../lib/gpt-live-preview.js";
import { applyElevenLabsVoice } from "../lib/speech-engine.js";
import {
  addElevenLabsVoice,
  addGptLiveVoice,
  loadVoiceChoice,
  saveVoiceChoice,
  type VoiceStack,
} from "../lib/voice-choice.js";

const uiDir = resolve(dirname(fileURLToPath(import.meta.url)), "../ui");

export const voiceSettingsRouter = new Hono();

voiceSettingsRouter.get("/", async (c) => {
  const html = await readFile(resolve(uiDir, "voice-settings.html"), "utf8");
  return c.html(html);
});

voiceSettingsRouter.get("/choice", async (c) => {
  return c.json({ choice: await loadVoiceChoice(), localOnly: isLocalOnly() });
});

voiceSettingsRouter.put("/choice", async (c) => {
  let body: { stack?: string; selectedElevenLabsVoiceId?: string; selectedGptLiveVoiceId?: string } = {};
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const choice = await loadVoiceChoice();
  if (body.stack === "cascade" || body.stack === "live" || body.stack === "live2") {
    if (isLocalOnly() && body.stack !== "cascade") {
      return c.json(
        { error: "Local-only mode is on. GPT-Live and the Speech Engine stay off until you allow cloud models in Intelligence Box." },
        409,
      );
    }
    choice.stack = body.stack as VoiceStack;
  }
  if (typeof body.selectedElevenLabsVoiceId === "string") {
    choice.selectedElevenLabsVoiceId = body.selectedElevenLabsVoiceId;
  }
  if (typeof body.selectedGptLiveVoiceId === "string") {
    choice.selectedGptLiveVoiceId = body.selectedGptLiveVoiceId;
  }
  const saved = await saveVoiceChoice(choice);
  if (saved.stack === "live2") {
    await applyElevenLabsVoice(saved.selectedElevenLabsVoiceId).catch((err) => {
      console.warn("[voice] speech engine voice update failed:", err);
    });
  }
  return c.json({ choice: saved });
});

voiceSettingsRouter.post("/elevenlabs", async (c) => {
  let body: { id?: string; name?: string } = {};
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const id = body.id?.trim() ?? "";
  const name = body.name?.trim() ?? "";
  if (!id || !name) return c.json({ error: "Name and voice id are required" }, 400);
  const choice = await addElevenLabsVoice(id, name);
  if (choice.stack === "live2") {
    await applyElevenLabsVoice(choice.selectedElevenLabsVoiceId).catch((err) => {
      console.warn("[voice] speech engine voice update failed:", err);
    });
  }
  return c.json({ choice });
});

voiceSettingsRouter.post("/gpt-live/preview", async (c) => {
  let body: { prompt?: string; name?: string } = {};
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  try {
    const preview = await previewGptLiveVoice({
      prompt: body.prompt ?? "",
      name: body.name ?? "",
    });
    return c.json({
      voice: { id: preview.id, name: preview.name, prompt: preview.prompt },
      wavBase64: preview.wav.toString("base64"),
    });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 502);
  }
});

voiceSettingsRouter.post("/gpt-live", async (c) => {
  let body: { id?: string; name?: string; prompt?: string } = {};
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const id = body.id?.trim() ?? "";
  const name = body.name?.trim() ?? "";
  const prompt = body.prompt?.trim() ?? "";
  const pending = pendingGptLivePreview();
  if (!pending || pending.id !== id || pending.name !== name) {
    return c.json({ error: "Generate a preview before saving it" }, 400);
  }
  const choice = await addGptLiveVoice({ id, name, prompt: prompt || pending.prompt });
  return c.json({ choice });
});

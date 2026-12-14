/**
 * LiveKit join token for the voice uplink UI (browser client).
 *
 * GET /api/token → { url, room, identity, token }
 * POST /api/token/end → { ok, ended } — delete ephemeral GPT-Live room (Stop)
 *
 * Intentionally unauthenticated so the local /voice/ UI keeps working.
 * iOS should prefer POST/GET /api/session/token (device bearer required).
 */

import { Hono } from "hono";
import { demoCompanion, demoSecretMatches } from "../lib/demo-companion.js";
import { endLiveConversation } from "../lib/livekit-session-end.js";
import { mintLiveKitClientToken, tokenStackForRequest } from "../lib/livekit-token.js";
import {
  digSpeechEngineNewsArticle,
  generateSilentTextReply,
  hushSpeechEngineReplies,
  isSpeechEngineStack,
  mintSpeechEngineConversationToken,
} from "../lib/speech-engine.js";
import { currentVoiceStack, loadVoiceChoice } from "../lib/voice-choice.js";

export const tokenRouter = new Hono();

tokenRouter.get("/token", async (c) => {
  if (demoCompanion() && !demoSecretMatches(c.req.header("x-demo-secret"))) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  await loadVoiceChoice();
  const stack = tokenStackForRequest(c.req.query("stack"), currentVoiceStack());
  if (stack === "live2") {
    const minted = await mintSpeechEngineConversationToken();
    if (!minted.ok) return c.json({ error: minted.error, voiceStack: "live2" }, minted.status);
    return c.json(minted.body);
  }
  const minted = await mintLiveKitClientToken({
    client: "web",
    stack: stack === "live" ? "live" : "cascade",
  });
  if (!minted.ok) {
    return c.json({ error: minted.error }, minted.status);
  }
  return c.json(minted.body);
});

/** Shhh on VOICE=live2 — stop the reply in progress. The session stays open. */
tokenRouter.post("/speech/hush", async (c) => {
  await hushSpeechEngineReplies();
  return c.json({ ok: true });
});

/** NVC practice start/end for VOICE=live2 (Speech Engine). Cascade/live use alfred.control. */
tokenRouter.post("/speech/nvc", async (c) => {
  if (!isSpeechEngineStack()) {
    return c.json({ error: "Speech NVC control requires VOICE=live2. Use the Talk NVC button on LiveKit stacks." }, 503);
  }
  let body: {
    action?: unknown;
    mode?: unknown;
    heat?: unknown;
    beginner?: unknown;
    topic?: unknown;
    topicSource?: unknown;
  };
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  if (
    body.action !== "start" &&
    body.action !== "end" &&
    body.action !== "configure" &&
    body.action !== "help"
  ) {
    return c.json({ error: "action must be start, end, configure, or help" }, 400);
  }
  const { applyNvcSpeechCommand } = await import("../lib/nvc-speech.js");
  const { primeVerbatimSpeech } = await import("../lib/speech-engine.js");
  const result = applyNvcSpeechCommand({
    action: body.action,
    mode:
      body.mode === "coach-demo" || body.mode === "me-practice" || body.mode === "live"
        ? body.mode
        : undefined,
    heat: body.heat === "mild" || body.heat === "warm" || body.heat === "hot" ? body.heat : undefined,
    beginner: typeof body.beginner === "boolean" ? body.beginner : undefined,
    topic: typeof body.topic === "string" ? body.topic : undefined,
    topicSource:
      body.topicSource === "user" || body.topicSource === "alfred" ? body.topicSource : undefined,
  });
  if (result.kick) {
    // Next user mic turn (or a short hush/restart) will carry scene/debrief context.
    primeVerbatimSpeech(
      body.action === "end"
        ? "Practice over. I'll score that with an NVC rubric and give you feedback."
        : "NVC practice is on. Let's begin.",
    );
  }
  return c.json({ ok: true, practice: result.practice, kick: result.kick ?? null });
});

tokenRouter.get("/speech/nvc/hud", async (c) => {
  const { getNvcHud } = await import("../lib/nvc-speech.js");
  const active = getNvcHud();
  if (!active) return c.json({ active: false });
  return c.json({ active: true, display: active.display, spokenAt: active.spokenAt });
});

/**
 * Dig into a headline from the last briefing/news rundown, then prime Speech Engine
 * so the next client user-message speaks the summary (Talk HUD headline clicks).
 * Body: { index?: number; match?: string; url?: string; title?: string }
 */
tokenRouter.post("/speech/news-dig", async (c) => {
  if (!isSpeechEngineStack()) {
    return c.json({ error: "News dig requires VOICE=live2." }, 503);
  }
  let body: { index?: unknown; match?: unknown; url?: unknown; title?: unknown };
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const index =
    typeof body.index === "number" && Number.isFinite(body.index)
      ? Math.max(1, Math.floor(body.index))
      : undefined;
  const match = typeof body.match === "string" ? body.match.trim() : undefined;
  const url = typeof body.url === "string" ? body.url.trim() : undefined;
  const title = typeof body.title === "string" ? body.title.trim() : undefined;
  if (index == null && !match && !url) {
    return c.json({ error: "index, match, or url is required" }, 400);
  }
  try {
    const { speech } = await digSpeechEngineNewsArticle({ index, match, url, title });
    return c.json({ ok: true, speech });
  } catch (err) {
    console.error("[speech] news-dig failed:", err);
    return c.json(
      { error: err instanceof Error ? err.message : String(err) },
      500,
    );
  }
});

/**
 * Typed chat turn without TTS (VOICE=live2 and local Talk composer).
 * Body: { text: string, modelId?: string }
 */
tokenRouter.post("/speech/text-turn", async (c) => {
  let body: { text?: string; modelId?: string; memoryScope?: { projectId?: string; mode?: "global" | "none" } };
  try {
    body = (await c.req.json()) as { text?: string; modelId?: string };
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const text = body.text?.trim();
  if (!text) return c.json({ error: "text is required" }, 400);
  try {
    const assistantText = await generateSilentTextReply(text, {
      modelId: body.modelId,
      memoryScope: body.memoryScope,
    });
    return c.json({ assistantText, ok: true });
  } catch (err) {
    console.error("[speech] text-turn failed:", err);
    return c.json(
      { error: err instanceof Error ? err.message : String(err) },
      500,
    );
  }
});

/** Desktop Talk Stop — same room delete as iOS POST /api/session/end. */
tokenRouter.post("/token/end", async (c) => {
  let sessionId: string | undefined;
  try {
    const body = (await c.req.json()) as { sessionId?: unknown; room?: unknown };
    if (typeof body.sessionId === "string") sessionId = body.sessionId;
    else if (typeof body.room === "string") sessionId = body.room;
  } catch {
    /* empty body still clears robot conversation flag */
  }
  await endLiveConversation(sessionId);
  return c.json({ ok: true, ended: true });
});

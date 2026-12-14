/**
 * Decide whether a live-note aside with Alfred is over.
 * The model judges meaning — "that's all", "thanks, back to the meeting",
 * "goodbye for now" — rather than a fixed phrase list.
 */

import { completeChatIfLocal } from "@alfred/provider-local";

const GROK_API_URL = "https://api.x.ai/v1/chat/completions";
const OPENAI_API_URL = "https://api.openai.com/v1/chat/completions";

function grokKey(): string | undefined {
  return process.env.GROK_API_KEY?.trim() || process.env.XAI_API_KEY?.trim() || undefined;
}

function openaiKey(): string | undefined {
  return process.env.OPENAI_API_KEY?.trim() || undefined;
}

export function parseAsideSignoff(raw: string): boolean {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return false;
  try {
    const parsed = JSON.parse(match[0]) as { end?: unknown };
    return parsed.end === true;
  } catch {
    return false;
  }
}

async function completeJson(opts: {
  url: string;
  apiKey: string;
  model: string;
  prompt: string;
}): Promise<string> {
  const res = await fetch(opts.url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${opts.apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: opts.model,
      temperature: 0,
      messages: [
        {
          role: "system",
          content:
            "You decide if a person is ending a short side conversation with their assistant and returning to a meeting. Reply with JSON only: {\"end\": true} or {\"end\": false}.",
        },
        { role: "user", content: opts.prompt },
      ],
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const payload = (await res.json().catch(() => ({}))) as {
    error?: { message?: string };
    choices?: Array<{ message?: { content?: string } }>;
  };
  if (!res.ok) throw new Error(payload.error?.message || `Sign-off check failed: ${res.status}`);
  const text = payload.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error("Sign-off check returned an empty response");
  return text;
}

export async function classifyAsideSignoff(opts: {
  text: string;
  recent?: string[];
  /** meeting: return to a recording. talk: return to quiet listening on the Talk tab. */
  scene?: "meeting" | "talk";
}): Promise<boolean> {
  const text = opts.text.trim();
  if (!text) return false;
  const recent = (opts.recent ?? []).map((line) => line.trim()).filter(Boolean).slice(-6);
  const talk = opts.scene === "talk";
  const prompt = [
    talk
      ? "The user is in a voice conversation with Alfred that started when they said a wake phrase. Before that, only a transcriber was listening."
      : "The user paused a meeting recording to ask Alfred a question. Alfred is still in that side conversation.",
    talk
      ? "Decide whether the latest utterance ends the conversation so Alfred should stop and go back to quiet listening."
      : "Decide whether the latest utterance ends that side conversation so the meeting recording should resume.",
    "End it when they are dismissing Alfred, thanking him and wrapping up, or saying they are done — in whatever wording they actually use, such as \"ok thanks I'm good for now\".",
    "Do not end it when they are still asking, clarifying, or requesting more information.",
    recent.length ? `Recent lines:\n${recent.join("\n")}` : "",
    `Latest utterance:\n${text}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  try {
    const local = await completeChatIfLocal({
      messages: [
        { role: "system", content: "Reply with JSON only: {\"end\": true} or {\"end\": false}." },
        { role: "user", content: prompt },
      ],
      json: true,
      temperature: 0,
    });
    if (local) return parseAsideSignoff(local);
  } catch (err) {
    console.warn("[notes] local aside sign-off failed:", err);
    return false;
  }

  const grok = grokKey();
  const openai = openaiKey();
  const grokModel = process.env.ALFRED_NOTES_GROK_MODEL?.trim() || "grok-4-fast-reasoning";
  const openaiModel = process.env.ALFRED_NOTES_OPENAI_MODEL?.trim() || "gpt-4o-mini";

  if (grok) {
    try {
      return parseAsideSignoff(
        await completeJson({ url: GROK_API_URL, apiKey: grok, model: grokModel, prompt }),
      );
    } catch (err) {
      console.warn("[notes] aside sign-off (grok) failed:", err);
    }
  }
  if (openai) {
    try {
      return parseAsideSignoff(
        await completeJson({ url: OPENAI_API_URL, apiKey: openai, model: openaiModel, prompt }),
      );
    } catch (err) {
      console.warn("[notes] aside sign-off (openai) failed:", err);
    }
  }
  return false;
}

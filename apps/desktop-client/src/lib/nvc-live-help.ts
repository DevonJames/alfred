/**
 * NVC Live Help for the phone. A text model writes the reply. ElevenLabs
 * speaks it. GPT-Live is not involved.
 */
import { buildNvcLiveHelpInstructions, isLocalOnly } from "@alfred/core";
import { completeChatText } from "@alfred/provider-local";
import { OpenAiResponsesLLMProvider } from "@alfred/provider-openai";
import { synthesizeNoteBriefMp3 } from "./notes/brief-tts.js";
import { loadVoiceChoice, selectedElevenLabsVoiceId } from "./voice-choice.js";

export async function nvcLiveHelp(statement: string): Promise<{ text: string; audioBase64?: string }> {
  const heard = statement.trim();
  if (!heard) throw new Error("Choose a line to answer.");
  const prompt = buildNvcLiveHelpInstructions(heard);
  const text = spokenLine(await complete(prompt));
  if (!text) throw new Error("The model returned an empty reply.");
  let audioBase64: string | undefined;
  if (!isLocalOnly()) {
    try {
      await loadVoiceChoice();
      const bytes = await synthesizeNoteBriefMp3(text, selectedElevenLabsVoiceId());
      audioBase64 = bytes.toString("base64");
    } catch (err) {
      console.warn("[nvc-live] speech synthesis failed; the phone will speak the text", err);
    }
  }
  return audioBase64 ? { text, audioBase64 } : { text };
}

async function complete(prompt: string): Promise<string> {
  const messages = [
    {
      role: "system" as const,
      content:
        "You write only the words Devon should say aloud to the other person. No labels, no quotes, no coaching.",
    },
    { role: "user" as const, content: prompt },
  ];
  if (isLocalOnly()) {
    return completeChatText({ messages, temperature: 0.4, maxTokens: 180 });
  }
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) throw new Error("OPENAI_API_KEY is missing on the Mac.");
  const llm = new OpenAiResponsesLLMProvider({ apiKey });
  let out = "";
  for await (const chunk of llm.generateStream({
    messages,
    modelPreset: "conversational",
    reasoningEffort: "none",
  })) {
    if (chunk.type === "token" && chunk.text) out += chunk.text;
    if (chunk.type === "error") throw new Error(chunk.error || "The text model failed.");
  }
  return out;
}

function spokenLine(raw: string): string {
  return raw
    .trim()
    .replace(/^(reply|response|nvc)\s*:\s*/i, "")
    .replace(/^["“]|["”]$/g, "")
    .trim();
}

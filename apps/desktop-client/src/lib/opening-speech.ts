/**
 * Speak one sentence without a GPT Live room.
 * Prompt-created GPT-Live voices are rejected by Realtime and by /audio/speech.
 * Prefer ElevenLabs (Alfred's saved Talk voice). Fall back to OpenAI TTS with a
 * built-in voice and the saved prompt as speaking instructions.
 */
import { synthesizeNoteBriefMp3 } from "./notes/brief-tts.js";
import { selectedElevenLabsVoiceId, selectedGptLiveVoice } from "./voice-choice.js";

const TTS_VOICES = new Set([
  "alloy",
  "ash",
  "ballad",
  "coral",
  "echo",
  "fable",
  "onyx",
  "nova",
  "sage",
  "shimmer",
  "verse",
  "marin",
  "cedar",
]);

export class OpeningSpeechError extends Error {
  constructor(
    message: string,
    readonly status = 502,
  ) {
    super(message);
  }
}

export async function speakOpeningLine(text: string): Promise<{ body: Buffer; contentType: string }> {
  const elevenKey = process.env.ELEVENLABS_API_KEY?.trim() || process.env.ELEVEN_API_KEY?.trim();
  if (elevenKey) {
    try {
      const body = await synthesizeNoteBriefMp3(text, selectedElevenLabsVoiceId());
      if (body.length) return { body, contentType: "audio/mpeg" };
    } catch (error) {
      if (!process.env.OPENAI_API_KEY?.trim()) {
        throw error instanceof OpeningSpeechError
          ? error
          : new OpeningSpeechError(error instanceof Error ? error.message : "ElevenLabs could not speak.");
      }
    }
  }

  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    throw new OpeningSpeechError("OPENAI_API_KEY or ELEVENLABS_API_KEY is required to speak.", 500);
  }
  const voice = selectedGptLiveVoice();
  return openAiTts({
    apiKey,
    text,
    voice: ttsVoiceName(voice?.id),
    instructions: voice?.prompt,
  });
}

function ttsVoiceName(id: string | undefined): string {
  const name = (id || "").trim().toLowerCase();
  if (TTS_VOICES.has(name)) return name;
  return "cedar";
}

async function openAiTts(opts: {
  apiKey: string;
  text: string;
  voice: string;
  instructions?: string;
}): Promise<{ body: Buffer; contentType: string }> {
  const base = (process.env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1").replace(/\/$/, "");
  const res = await fetch(`${base}/audio/speech`, {
    method: "POST",
    headers: { authorization: `Bearer ${opts.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: "gpt-4o-mini-tts",
      input: opts.text,
      voice: opts.voice,
      response_format: "mp3",
      ...(opts.instructions ? { instructions: opts.instructions } : {}),
    }),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 240);
    throw new OpeningSpeechError(detail || `OpenAI TTS refused the opening line (${res.status}).`);
  }
  return { body: Buffer.from(await res.arrayBuffer()), contentType: "audio/mpeg" };
}

export function pcmToWav(pcm: Buffer, sampleRate: number): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

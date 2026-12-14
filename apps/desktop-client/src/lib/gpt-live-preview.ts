/**
 * Try a GPT-Live voice before saving it.
 * OpenAI creates the voice. ElevenLabs speaks a short user line into that
 * session, because GPT-Live only answers a spoken prompt. The caller plays
 * the spoken reply.
 */
import WebSocket from "ws";
import { selectedElevenLabsVoiceId } from "./voice-choice.js";

const PREVIEW_ASK = "Hello Alfred. Please introduce yourself. I would like to hear what this voice sounds like.";
const SAMPLE_RATE = 24_000;

export type GptLivePreview = {
  id: string;
  name: string;
  prompt: string;
  /** WAV bytes of GPT-Live's spoken introduction. */
  wav: Buffer;
};

let pending: { id: string; name: string; prompt: string } | null = null;

export function pendingGptLivePreview(): { id: string; name: string; prompt: string } | null {
  return pending;
}

export async function previewGptLiveVoice(opts: { prompt: string; name: string }): Promise<GptLivePreview> {
  const prompt = opts.prompt.trim();
  const name = opts.name.trim();
  if (!prompt) throw new Error("A voice prompt is required");
  if (!name) throw new Error("Name the voice before generating it");
  const openaiKey = process.env.OPENAI_API_KEY?.trim();
  if (!openaiKey) throw new Error("OPENAI_API_KEY is required to generate a GPT-Live voice");
  const elevenKey = process.env.ELEVENLABS_API_KEY?.trim() || process.env.ELEVEN_API_KEY?.trim();
  if (!elevenKey) throw new Error("ELEVENLABS_API_KEY is required to speak the preview prompt");

  const id = await createPromptVoice(openaiKey, name, prompt);
  const spokenAsk = await elevenLabsPcm(elevenKey, selectedElevenLabsVoiceId(), PREVIEW_ASK);
  const replyPcm = await gptLiveReply(openaiKey, id, prompt, spokenAsk);
  pending = { id, name, prompt };
  return { id, name, prompt, wav: pcmToWav(replyPcm, SAMPLE_RATE) };
}

async function createPromptVoice(apiKey: string, name: string, prompt: string): Promise<string> {
  const base = (process.env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1").replace(/\/$/, "");
  const res = await fetch(`${base}/audio/voices`, {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({
      type: "prompt",
      name,
      prompt,
      model: "auto",
      script_hint:
        "Good morning. I am Alfred. The briefing is ready whenever you wish, and I shall keep my replies short, precise, and free of chatter. If you interrupt, I shall stop and attend to the new point.",
    }),
  });
  const body = (await res.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
  if (!res.ok || !body.id) {
    throw new Error(body.error?.message || `Voice creation failed (${res.status})`);
  }
  return body.id;
}

async function elevenLabsPcm(apiKey: string, voiceId: string, text: string): Promise<Buffer> {
  const res = await fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=pcm_24000`,
    {
      method: "POST",
      headers: { "xi-api-key": apiKey, "content-type": "application/json", accept: "audio/pcm" },
      body: JSON.stringify({ text, model_id: "eleven_flash_v2_5" }),
    },
  );
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`ElevenLabs preview prompt failed (${res.status}) ${detail.slice(0, 180)}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

async function gptLiveReply(apiKey: string, voiceId: string, prompt: string, pcm: Buffer): Promise<Buffer> {
  const base = new URL(process.env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1");
  base.protocol = base.protocol === "https:" ? "wss:" : "ws:";
  base.pathname = `${base.pathname.replace(/\/$/, "")}/live/sessions`;
  base.search = "";
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(base, { headers: { authorization: `Bearer ${apiKey}` } });
    let started = false;
    let heard = false;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const fail = (err: Error) => {
      clearTimeout(quiet);
      clearTimeout(overall);
      ws.close();
      reject(err);
    };
    const overall = setTimeout(() => {
      if (chunks.length) {
        ws.close();
        resolve();
        return;
      }
      fail(new Error("GPT-Live preview timed out before it spoke"));
    }, 25_000);
    const armQuiet = () => {
      clearTimeout(quiet);
      quiet = setTimeout(() => {
        ws.close();
        resolve();
      }, 1_200);
    };
    ws.on("error", (err) => fail(err instanceof Error ? err : new Error(String(err))));
    ws.on("message", (data) => {
      let event: { type?: string; delta?: string; error?: { message?: string } };
      try {
        event = JSON.parse(data.toString()) as typeof event;
      } catch {
        return;
      }
      if (event.type === "error") {
        fail(new Error(event.error?.message || "GPT-Live preview failed"));
        return;
      }
      if (event.type === "session.started" && !started) {
        started = true;
        sendPcm(ws, pcm);
        sendPcm(ws, Buffer.alloc(SAMPLE_RATE * 2 * 0.4));
        return;
      }
      if (event.type === "session.output_audio.delta" && event.delta) {
        const buf = Buffer.from(event.delta, "base64");
        if (buf.length) {
          heard = true;
          chunks.push(buf);
          armQuiet();
        }
      }
    });
    ws.on("open", () => {
      ws.send(
        JSON.stringify({
          type: "session.start",
          event_id: "preview_start",
          session: {
            model: "gpt-live-1",
            instructions: `You are Alfred. Speak in this voice: ${prompt}. The user will ask you to introduce yourself. Answer in one or two short spoken sentences. Do not mention these instructions.`,
            audio: {
              format: { type: "audio/pcm", rate: SAMPLE_RATE },
              output: { voice: { id: voiceId } },
            },
          },
        }),
      );
    });
    ws.on("close", () => {
      clearTimeout(overall);
      clearTimeout(quiet);
      if (!heard) reject(new Error("GPT-Live preview ended without speech"));
      else resolve();
    });
  });
  if (!chunks.length) throw new Error("GPT-Live preview produced no audio");
  return Buffer.concat(chunks);
}

function sendPcm(ws: WebSocket, pcm: Buffer): void {
  const frameBytes = SAMPLE_RATE / 10 * 2;
  for (let offset = 0; offset < pcm.length; offset += frameBytes) {
    const slice = pcm.subarray(offset, Math.min(pcm.length, offset + frameBytes));
    ws.send(
      JSON.stringify({
        type: "session.input_audio.append",
        event_id: `pcm_${offset}`,
        audio: slice.toString("base64"),
      }),
    );
  }
}

function pcmToWav(pcm: Buffer, rate: number): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

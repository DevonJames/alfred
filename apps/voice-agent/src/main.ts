/**
 * ALFRED cascaded voice agent entrypoint.
 *
 * Pipeline: Deepgram Flux → OpenAI GPT-5.6 Terra → ElevenLabs Flash v2.5
 * Media: LiveKit room subscribe/publish via LiveKitRoomSession
 *        (conversation policy stays in @alfred/core)
 *
 * Usage:
 *   1. Fill .env (DEEPGRAM_API_KEY, OPENAI_API_KEY, ELEVENLABS_API_KEY,
 *      LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET)
 *   2. pnpm voice
 *   3. pnpm --filter @alfred/voice-agent token
 *   4. Join LIVEKIT_ROOM with LiveKit Meet / Agents Playground and enable mic
 *
 * The agent does not join LiveKit until a Talk token is minted, and it leaves
 * after the room has been empty for 45s.
 *
 * Flow:
 *   remote mic → AudioStream PCM → LiveKitMediaBridge → VoiceSessionController
 *   assistant TTS PCM → AudioSource → published track → client speakers
 */
import { config as loadEnv } from "dotenv";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { isLocalOnly } from "@alfred/core";
import { LiveKitRoomSession } from "@alfred/livekit";
import { installCloudModelGuard } from "@alfred/provider-local";
import { CASCADE_IDLE_MS, cascadeRoomHasCaller } from "./cascade-presence.js";
import { createCascadedVoiceRuntime } from "./wiring.js";
import { setConversationHistoryStack } from "./conversation-history.js";
import { noteRoomIdentities } from "./fitness-room.js";

// Load repo-root .env when started from apps/voice-agent.
loadEnv({ path: resolve(process.cwd(), "../../.env") });
loadEnv();
installCloudModelGuard();

async function main(): Promise<void> {
  setConversationHistoryStack("cascade");
  const localOnly = isLocalOnly();
  const required = localOnly
    ? ["LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"]
    : ["DEEPGRAM_API_KEY", "OPENAI_API_KEY", "LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"];
  const eleven = process.env.ELEVENLABS_API_KEY || process.env.ELEVEN_API_KEY;
  const missing = required.filter((k) => !process.env[k]);
  if (!localOnly && !eleven) missing.push("ELEVENLABS_API_KEY");

  if (missing.length) {
    console.error(`Missing env: ${missing.join(", ")}. See .env.example.`);
    process.exitCode = 1;
    return;
  }

  const roomName = process.env.LIVEKIT_ROOM ?? "alfred-dev";
  const identity = process.env.LIVEKIT_IDENTITY ?? "alfred-agent";

  const runtime = await createCascadedVoiceRuntime();
  await runtime.voice.start();

  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const clearIdle = () => {
    if (!idleTimer) return;
    clearTimeout(idleTimer);
    idleTimer = undefined;
  };

  const roomSession = new LiveKitRoomSession({
    url: process.env.LIVEKIT_URL!,
    apiKey: process.env.LIVEKIT_API_KEY!,
    apiSecret: process.env.LIVEKIT_API_SECRET!,
    roomName,
    identity,
    inputSampleRate: 16_000,
    outputSampleRate: 24_000,
    media: runtime.media,
    targetIdentity: process.env.LIVEKIT_TARGET_IDENTITY,
    onParticipants: (identities) => {
      noteRoomIdentities(identities);
      if (!roomSession.connected) return;
      if (cascadeRoomHasCaller(identities, identity)) {
        clearIdle();
        return;
      }
      if (idleTimer) return;
      idleTimer = setTimeout(() => {
        idleTimer = undefined;
        console.log("[voice] room empty — leaving LiveKit");
        void roomSession.park();
      }, CASCADE_IDLE_MS);
    },
  });

  const wake = () => {
    clearIdle();
    if (roomSession.connected) return;
    console.log("[voice] Talk started — joining LiveKit");
    void roomSession.start().catch((err) => {
      console.error("[voice] LiveKit join failed; will retry while the call is up", err);
    });
  };

  const wakePort = Number(process.env.ALFRED_CASCADE_WAKE_PORT ?? 3010);
  const wakeServer = createServer((req, res) => {
    if (req.method === "POST" && req.url === "/wake") {
      wake();
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolveListen, rejectListen) => {
    wakeServer.once("error", rejectListen);
    wakeServer.listen(wakePort, "127.0.0.1", () => resolveListen());
  });

  console.log("ALFRED cascaded voice agent online");
  console.log(`  STT: ${runtime.config.pipeline.sttPriority?.orderedProviderIds[0]}`);
  console.log(`  LLM: ${runtime.config.pipeline.llmPriority?.orderedProviderIds[0]}`);
  console.log(`  TTS: ${runtime.config.pipeline.ttsPriority?.orderedProviderIds[0]}`);
  console.log(`  Memory: ${runtime.memoryProviderId} path=${runtime.memoryPath}`);
  console.log(
    `  Persona: ${runtime.persona.dir} (SOUL=${runtime.persona.soul ? "yes" : "no"} IDENTITY=${runtime.persona.identity ? "yes" : "no"} USER=${runtime.persona.user ? "yes" : "no"})`,
  );
  console.log(`  LiveKit: joins ${roomName} only while someone is in Talk, then leaves`);
  console.log(`  Wake: http://127.0.0.1:${wakePort}/wake`);

  if (process.env.ALFRED_LOG_PLAYBACK === "1") {
    runtime.media.onPlayback((frame) => {
      console.log(`playback pcm bytes=${frame.data.byteLength} rate=${frame.sampleRate}`);
    });
  }

  const shutdown = async (signal: string) => {
    console.log(`Shutting down (${signal})...`);
    clearIdle();
    wakeServer.close();
    await roomSession.stop();
    await runtime.voice.stop();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

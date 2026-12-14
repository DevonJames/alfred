/**
 * ALFRED experimental GPT-Live voice agent (LiveKit Agents + OpenAI GPT-Live-1).
 *
 * Separate from the cascade stack (Deepgram → Terra → ElevenLabs).
 * Voice: a saved prompt-to-voice (default Alfred description), or a named
 * builtin via ALFRED_GPT_LIVE_VOICE.
 *
 * Usage:
 *   1. OPENAI_API_KEY with GPT-Live alpha access + LIVEKIT_* in .env
 *   2. pnpm voice:live   (or: make alfred VOICE=live)
 *   3. Desktop/iOS mint tokens with ALFRED_VOICE_STACK=live — each Talk gets a
 *      fresh room + agent dispatch so the job ends when the client leaves.
 *
 * Do not run pnpm voice and pnpm voice:live against the same room at once.
 */
import { isEchoTranscript, isLocalOnly } from "@alfred/core";
import { GptLiveSelfVoice } from "./live/self-voice-input.js";
import { config as loadEnv } from "dotenv";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type JobContext,
  type JobRequest,
  ServerOptions,
  cli,
  defineAgent,
  voice,
} from "@livekit/agents";
import {
  RoomEvent,
  TrackKind,
  type RemoteParticipant,
  type Room,
  type TrackPublication,
} from "@livekit/rtc-node";
import * as openai from "@livekit/agents-plugin-openai";
import { formatNewsForDisplay } from "@alfred/briefing";
import {
  buildNvcDebriefInstructions,
  buildNvcLiveHelpInstructions,
  buildNvcLiveListenInstructions,
  buildNvcOpeningInstructions,
  buildNvcPracticeInstructions,
  nvcHeardIsHelpEcho,
  clipMeetingContext,
  meetingAsideBlock,
  normalizeNvcConfig,
  parseNvcVoiceCommand,
  type NvcPracticeState,
  type UiCommand,
} from "@alfred/core";
import { createAlfredBrain } from "./brain.js";
import { handleLiveControlPayload } from "./live/control.js";
import { buildLiveBackendInstructions, buildLiveVoiceInstructions } from "./live/instructions.js";
import { isCompanionVoiceIdentity } from "./companion-voice.js";
import { readVoicePrelude } from "./voice-prelude.js";
import { chunkAppend, clipAppend } from "./live/append-clip.js";
import { DeepResearch } from "./live/deep-research.js";
import { resolveGptLiveVoice } from "./live/gpt-live-voice.js";
import { createAlfredLiveTools } from "./live/tools.js";
import { createRoomUiTranscriptPublisher } from "./live/ui-transcripts.js";
import { appendConversationTurn, setConversationHistoryStack } from "./conversation-history.js";
import { quietLiveKitSpeechLogs } from "./live/quiet-livekit-logs.js";

quietLiveKitSpeechLogs();
loadEnv({ path: resolve(process.cwd(), "../../.env") });
loadEnv();
if (isLocalOnly()) {
  console.error(
    "[voice:live] Local-only mode is on. GPT-Live is a cloud model, so this worker will not start. Use Talk with the cascade voice worker instead.",
  );
  process.exit(1);
}
setConversationHistoryStack("live");

export const LIVE_AGENT_NAME = process.env.LIVEKIT_AGENT_NAME?.trim() || "alfred-live";
const LIVE_IDENTITY = process.env.LIVEKIT_IDENTITY?.trim() || "alfred-agent";
const BACKEND_MODEL = process.env.ALFRED_GPT_LIVE_BACKEND_MODEL?.trim() || "gpt-5.6-luna";

function isPhoneIdentity(identity: string): boolean {
  return identity.startsWith("alfred-ios");
}

function isFitnessIdentity(identity: string): boolean {
  return identity.startsWith("alfred-fitness");
}

function isRobotIdentity(identity: string): boolean {
  return identity.startsWith("alfred-robot");
}

/** Desktop Talk uplink (`/voice/` → GET /api/token with client=web). */
function isWebIdentity(identity: string): boolean {
  return identity.startsWith("alfred-client");
}

function isTalkingIdentity(identity: string): boolean {
  return (
    isPhoneIdentity(identity) ||
    isWebIdentity(identity) ||
    isRobotIdentity(identity) ||
    isFitnessIdentity(identity)
  );
}

function talkersInRoom(room: Room): RemoteParticipant[] {
  return talkingPeers(room).filter((participant) => !isRobotIdentity(participant.identity));
}

function isRobotLiveRoom(name: string | undefined | null): boolean {
  return (name ?? "").startsWith("alfred-bot-");
}

function phonesInRoom(room: Room): RemoteParticipant[] {
  return [...room.remoteParticipants.values()].filter((p) => isPhoneIdentity(p.identity));
}

function talkingPeers(room: Room): RemoteParticipant[] {
  return [...room.remoteParticipants.values()].filter((p) => isTalkingIdentity(p.identity));
}

function subscribeAudio(publication: TrackPublication): void {
  const pub = publication as TrackPublication & { setSubscribed?: (v: boolean) => void };
  pub.setSubscribed?.(true);
}

function phoneHasSubscribedMic(participant: RemoteParticipant): boolean {
  for (const publication of participant.trackPublications.values()) {
    if (publication.kind === TrackKind.KIND_AUDIO && publication.track) return true;
  }
  return false;
}

function requestPhoneAudio(participant: RemoteParticipant): void {
  for (const publication of participant.trackPublications.values()) {
    if (publication.kind === TrackKind.KIND_AUDIO) subscribeAudio(publication);
  }
}

/** Prefer a live mic — phone, then desktop web, then AlfredBot. */
function pickTalkingPhone(room: Room): RemoteParticipant | undefined {
  const peers = talkingPeers(room);
  const phones = peers.filter((p) => isPhoneIdentity(p.identity));
  const fitness = peers.filter((p) => isFitnessIdentity(p.identity));
  const webs = peers.filter((p) => isWebIdentity(p.identity));
  const robots = peers.filter((p) => isRobotIdentity(p.identity));
  const withPub = (list: RemoteParticipant[]) =>
    list.find((p) =>
      [...p.trackPublications.values()].some((pub) => pub.kind === TrackKind.KIND_AUDIO),
    );
  return (
    phones.find(phoneHasSubscribedMic) ??
    fitness.find(phoneHasSubscribedMic) ??
    webs.find(phoneHasSubscribedMic) ??
    robots.find(phoneHasSubscribedMic) ??
    withPub(phones) ??
    withPub(fitness) ??
    withPub(webs) ??
    withPub(robots) ??
    phones.at(-1) ??
    fitness.at(-1) ??
    webs.at(-1) ??
    robots.at(-1)
  );
}

/**
 * GPT-Live dies if we bind before the mic track is subscribed. Wait for a
 * live Talk peer: iPhone, desktop web, or AlfredBot.
 */
async function waitForTalkingPhone(room: Room, timeoutMs = 30_000): Promise<string | undefined> {
  const ready = (): string | undefined => {
    for (const peer of talkingPeers(room)) {
      requestPhoneAudio(peer);
      if (phoneHasSubscribedMic(peer)) return peer.identity;
    }
    return undefined;
  };
  const existing = ready();
  if (existing) return existing;

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve(pickTalkingPhone(room)?.identity);
    }, timeoutMs);

    const settleIfReady = () => {
      const identity = ready();
      if (!identity) return;
      cleanup();
      resolve(identity);
    };

    const onPublished = (publication: TrackPublication, participant: RemoteParticipant) => {
      if (!isTalkingIdentity(participant.identity)) return;
      if (publication.kind === TrackKind.KIND_AUDIO) subscribeAudio(publication);
      settleIfReady();
    };

    const cleanup = () => {
      clearTimeout(timer);
      room.off(RoomEvent.ParticipantConnected, settleIfReady);
      room.off(RoomEvent.TrackPublished, onPublished);
      room.off(RoomEvent.TrackSubscribed, settleIfReady);
    };

    room.on(RoomEvent.ParticipantConnected, settleIfReady);
    room.on(RoomEvent.TrackPublished, onPublished);
    room.on(RoomEvent.TrackSubscribed, settleIfReady);
  });
}

/** Cover a Talk remount flicker. Hangup deletes the room; this is only a backup. */
const PHONE_LEAVE_GRACE_MS = 400;

/**
 * Robot stays in the shared room with no mic. When the phone leaves, wait a
 * short grace then end GPT-Live — do not burn session minutes waiting.
 */
function watchRobotPhone(
  room: Room,
  session: voice.AgentSession,
  initialIdentity: string,
  onPhoneGone: () => void,
): void {
  let current = initialIdentity;
  let grace: ReturnType<typeof setTimeout> | null = null;

  const cancelGrace = () => {
    if (!grace) return;
    clearTimeout(grace);
    grace = null;
  };

  const link = (identity: string) => {
    cancelGrace();
    if (!identity || identity === current) return;
    current = identity;
    session._roomIO?.setParticipant(identity);
    console.log(`[voice:live] rebound input to ${identity}`);
  };

  room.on(RoomEvent.TrackPublished, (publication, participant) => {
    if (!isTalkingIdentity(participant.identity)) return;
    if (publication.kind !== TrackKind.KIND_AUDIO) return;
    subscribeAudio(publication);
  });

  room.on(RoomEvent.TrackSubscribed, (_track, publication, participant) => {
    if (!isTalkingIdentity(participant.identity)) return;
    if (publication.kind !== TrackKind.KIND_AUDIO) return;
    link(participant.identity);
  });

  room.on(RoomEvent.ParticipantConnected, (participant) => {
    if (
      !isPhoneIdentity(participant.identity) &&
      !isWebIdentity(participant.identity) &&
      !isFitnessIdentity(participant.identity)
    ) {
      return;
    }
    cancelGrace();
    requestPhoneAudio(participant);
  });

  room.on(RoomEvent.ParticipantDisconnected, (participant) => {
    if (isRobotIdentity(participant.identity)) {
      cancelGrace();
      return;
    }
    if (isPhoneIdentity(participant.identity) && talkersInRoom(room).length === 0) {
      console.log(
        `[voice:live] iPhone ${participant.identity} left — ${PHONE_LEAVE_GRACE_MS}ms grace`,
      );
      cancelGrace();
      grace = setTimeout(() => {
        grace = null;
        if (talkersInRoom(room).length) return;
        console.log("[voice:live] phone did not return — ending GPT-Live job");
        onPhoneGone();
      }, PHONE_LEAVE_GRACE_MS);
      return;
    }
    if (participant.identity !== current) return;
    const next = pickTalkingPhone(room);
    if (next && phoneHasSubscribedMic(next)) {
      link(next.identity);
      return;
    }
    if (talkersInRoom(room).length) {
      cancelGrace();
      return;
    }
    console.log(`[voice:live] iPhone ${current} left — ${PHONE_LEAVE_GRACE_MS}ms grace`);
    cancelGrace();
    grace = setTimeout(() => {
      grace = null;
      const returned = pickTalkingPhone(room);
      if (returned) {
        if (phoneHasSubscribedMic(returned)) link(returned.identity);
        return;
      }
      if (talkersInRoom(room).length) return;
      console.log("[voice:live] phone did not return — ending GPT-Live job");
      onPhoneGone();
    }, PHONE_LEAVE_GRACE_MS);
  });
}

export default defineAgent({
  entry: async (ctx: JobContext) => {
    const missing = [
      "OPENAI_API_KEY",
      "LIVEKIT_URL",
      "LIVEKIT_API_KEY",
      "LIVEKIT_API_SECRET",
    ].filter((k) => !process.env[k]);
    if (missing.length) {
      throw new Error(`Missing env: ${missing.join(", ")}`);
    }

    const brain = await createAlfredBrain();
    const roomName = ctx.room.name || ctx.job.room?.name || "";
    const prelude = roomName ? await readVoicePrelude(roomName) : null;
    const ui = createRoomUiTranscriptPublisher(() => ctx.room);
    const sessionPolicy = { companion: false };
    let nvcPractice: NvcPracticeState | null = null;
    let lastNvcHeard = "";
    let lastNvcHelpSpoken = "";
    /** True while the Help line should be allowed to finish. */
    let nvcLiveHelping = false;
    let restoreVoiceInstructions: (() => Promise<void>) | undefined;
    const tools = createAlfredLiveTools(brain, {
      sessionPolicy,
      publishExpression: (event) => ui.publishExpression(event),
      onActivity: (event) => ui.publishActivity(event.text, event.memory),
      showStructuredCaption: (speech, display) => {
        ui.beginCaption(speech, { layout: "briefing", display });
      },
      getNvcPractice: () =>
        nvcPractice?.active
          ? { mode: nvcPractice.mode, heat: nvcPractice.heat, topic: nvcPractice.topic }
          : null,
      clearNvcPractice: () => {
        nvcPractice = null;
        void restoreVoiceInstructions?.().catch((err) =>
          console.warn("[voice:live] restore voice instructions after NVC failed:", err),
        );
      },
      showNvcRubric: (speech, display) => {
        ui.beginCaption(speech, { layout: "nvc-rubric", display });
      },
    });
    const liveVoice = await resolveGptLiveVoice();
    const voiceLabel =
      typeof liveVoice.voice === "string" ? liveVoice.voice : liveVoice.voice.id;
    const voiceInstructions = [
      await buildLiveVoiceInstructions(brain, { prelude }),
      liveVoice.instruction ? `Speak in this voice: ${liveVoice.instruction}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    const backendInstructions = await buildLiveBackendInstructions(brain);

    console.log("[voice:live] job starting");
    console.log(`  Memory: ${brain.memoryProviderId} path=${brain.memoryPath}`);
    console.log(
      `  Persona: ${brain.persona.dir} (SOUL=${brain.persona.soul ? "yes" : "no"} IDENTITY=${brain.persona.identity ? "yes" : "no"} USER=${brain.persona.user ? "yes" : "no"})`,
    );
    console.log(
      `  GPT-Live voice=${voiceLabel} (${liveVoice.source}) backend=${BACKEND_MODEL}`,
    );
    console.log(`  Room=${ctx.room.name} job=${ctx.job.id}`);

    const model = new openai.realtime.GPTLiveModel({
      voice: liveVoice.voice,
      responsesOptions: {
        model: BACKEND_MODEL,
        instructions: backendInstructions,
        parallelToolCalls: true,
      },
    });

    const session = new voice.AgentSession({
      llm: model,
    });
    const selfVoice = new GptLiveSelfVoice();

    /** Accumulated assistant transcript for the current speaking turn (GPT-Live deltas). */
    let assistantAcc = "";
    /** Last full reply, kept through the post-speech echo window. */
    let lastAssistantSpeech = "";
    let lastAcceptedUser = "";
    let echoGuardUntil = 0;

    const heardOwnVoice = (text: string): boolean => {
      const inWindow = assistantAcc.length > 0 || Date.now() < echoGuardUntil;
      if (!inWindow) return false;
      return isEchoTranscript({
        heard: text,
        assistantSpeech: assistantAcc || lastAssistantSpeech,
        userTurn: lastAcceptedUser,
        aggressiveShort: true,
      });
    };

    const agent = voice.Agent.create({
      instructions: voiceInstructions,
      tools,
      async onEnter(agentCtx) {
        restoreVoiceInstructions = async () => {
          await agent.updateInstructions(voiceInstructions);
        };
        try {
          const duplex = agentCtx.agent.duplexSession as openai.realtime.GPTLiveSession;
          // Live assistant captions from GPT-Live output transcript deltas — never await.
          duplex.on("transcript_delta", (ev: { text?: string }) => {
            if (closed || !ev.text) return;
            if (!assistantAcc) ui.beginCaption("");
            assistantAcc += ev.text;
            ui.revealCaption(assistantAcc);
          });
        } catch (err) {
          console.warn("[voice:live] duplex transcript hook failed:", err);
        }
      },
      async transcriptionNode(_agentCtx, text) {
        // Also tee framework transcription streams when present (pass-through + HUD).
        return ui.teeTranscription(text);
      },
    });

    let closed = false;
    const closeEverything = async (reason: string) => {
      if (closed) return;
      closed = true;
      console.log(`[voice:live] closing session (${reason})`);
      try {
        session.shutdown({ drain: false });
      } catch (err) {
        console.warn("[voice:live] session.shutdown failed:", err);
      }
      try {
        await session.close();
      } catch (err) {
        console.warn("[voice:live] session.close failed:", err);
      }
      try {
        await model.close();
      } catch (err) {
        console.warn("[voice:live] model.close failed:", err);
      }
    };

    ctx.addShutdownCallback(async () => {
      await closeEverything("job_shutdown");
    });

    session.on(voice.AgentSessionEventTypes.Close, (ev) => {
      console.log(`[voice:live] AgentSession close reason=${ev.reason}`);
      if (!closed) ctx.shutdown(`session_close:${String(ev.reason)}`);
    });

    session.on(voice.AgentSessionEventTypes.Error, (ev) => {
      const errText = String((ev as { error?: unknown }).error ?? ev);
      console.error("[voice:live] AgentSession error:", ev.error);
      if (/credit|quota|billing|balance.?exhausted|insufficient/i.test(errText)) {
        console.error(
          "[voice:live] OpenAI billing/credits exhausted — GPT-Live cannot fail over to Grok. " +
            "Run cascade instead: `make alfred` (Deepgram → Grok → ElevenLabs) with GROK_API_KEY set.",
        );
      }
    });

    const duplexSession = (): openai.realtime.GPTLiveSession | undefined => {
      try {
        return agent.duplexSession as openai.realtime.GPTLiveSession;
      } catch {
        return undefined;
      }
    };

    const research = new DeepResearch({
      bridge: {
        appendThinking: (text) => {
          for (const part of chunkAppend(text)) duplexSession()?.appendThinking(part);
        },
        appendCommentary: (text) => {
          for (const part of chunkAppend(text)) duplexSession()?.appendCommentary(part);
        },
        speakNow: (instructions) => {
          try {
            session.generateReply({ instructions, inputModality: "text" });
          } catch (err) {
            console.warn("[voice:live] research offer failed:", err);
          }
        },
        setResearching: (active) => ui.publishResearch(active),
      },
    });

    session.on(voice.AgentSessionEventTypes.AgentStateChanged, (ev) => {
      if (closed) return;
      research.noteSpeaking(ev.newState === "speaking");
      if (ev.oldState === "speaking" && ev.newState !== "speaking") {
        if (nvcLiveHelping) {
          nvcLiveHelping = false;
          void agent.updateInstructions(liveListenInstructions()).catch((err) =>
            console.warn("[voice:live] NVC live listen restore failed:", err),
          );
        }
        ui.endCaption(ev.newState === "listening" ? "complete" : "interrupted");
        if (assistantAcc) lastAssistantSpeech = assistantAcc;
        echoGuardUntil = Date.now() + 2500;
        selfVoice.tail();
        assistantAcc = "";
        ui.resetAssistant();
      }
    });

    let enrichGen = 0;
    let lastUserSource: "voice" | "text" = "voice";
    const recallInFlight = new Set<string>();

    /**
     * Retrieve memory before the reply is allowed to start. The lookup is
     * fast, and answering first makes Alfred deny facts it already stores.
     */
    const enrichUserTurn = async (
      text: string,
      source: "voice" | "text" = "voice",
    ): Promise<{ memoryBlock: string; spoken: boolean }> => {
      const gen = ++enrichGen;
      lastUserSource = source;
      ui.releaseStructured();
      assistantAcc = "";

      void brain.memory
        .commitTurn({
          profileId: brain.profileId,
          sessionId: brain.sessionId,
          turnId: `turn_${Date.now().toString(36)}`,
          role: "user",
          text,
          metadata: {
            stack: "gpt-live",
            jobId: ctx.job.id,
            memoryScope: (await import("./memory-scope.js")).getVoiceMemoryScope(),
          },
        })
        .catch((err) => console.error("[voice:live] commitTurn (user) failed:", err));
      void appendConversationTurn({ role: "user", text, source, stack: "live" }).catch((err) =>
        console.error("[voice:live] conversation history (user) failed:", err),
      );

      try {
        const [memory, decision] = await Promise.all([
          brain.memory.retrieve({
            text,
            profileId: brain.profileId,
            sessionId: brain.sessionId,
            limit: 10,
            memoryScope: (await import("./memory-scope.js")).getVoiceMemoryScope(),
          }),
          sessionPolicy.companion
            ? Promise.resolve({ action: "chat" as const, appendOffer: false, systemHint: undefined })
            : brain.briefing.handleUserTurn(text),
        ]);
        if (closed || gen !== enrichGen) return { memoryBlock: "", spoken: false };

        const top = memory.items[0]?.content?.split("\n")[0]?.trim() ?? "";
        const supervisor = top.match(/\b(?:hasSupervisor|reportsTo|supervisorOf)\s+(.+)$/i);
        ui.publishActivity("Searching memory", {
          label: (supervisor?.[1] || top || text).trim(),
          kind: "search",
        });

        const memoryBlock = memory.items.map((m, i) => `[${i + 1}] ${m.content}`).join("\n");
        const duplex = duplexSession();
        if (duplex && memoryBlock) {
          duplex.appendThinking(clipAppend(`Retrieved long-term memory for this turn:\n${memoryBlock}`));
        }

        if (decision.action === "chat" && decision.appendOffer && duplex) {
          duplex.appendThinking(
            clipAppend(
              `${decision.systemHint ?? ""}\nAfter your short reply, ask: ${brain.briefing.offerCloser}`,
            ),
          );
        } else if (decision.action === "play") {
          if (decision.newsHeadlines?.length) {
            brain.news.rememberHeadlines(decision.newsHeadlines);
          }
          ui.beginCaption(decision.speech, {
            layout: "briefing",
            display: decision.payload.display,
          });
          ui.revealCaption(decision.speech);
          duplex?.appendCommentary(clipAppend(decision.speech));
          return { memoryBlock, spoken: true };
        } else if (decision.action === "playNews") {
          if (decision.newsHeadlines?.length) {
            brain.news.rememberHeadlines(decision.newsHeadlines);
          }
          ui.beginCaption(decision.speech, {
            layout: "briefing",
            display: formatNewsForDisplay(decision.newsHeadlines ?? []),
          });
          duplex?.appendCommentary(clipAppend(decision.speech));
          return { memoryBlock, spoken: true };
        } else if (decision.action === "decline") {
          ui.beginCaption("");
          ui.revealCaption(decision.speech);
          duplex?.appendCommentary(clipAppend(decision.speech));
          return { memoryBlock, spoken: true };
        }

        return { memoryBlock, spoken: false };
      } catch (err) {
        console.warn("[voice:live] turn enrichment failed:", err);
        return { memoryBlock: "", spoken: false };
      }
    };

    const recallInstructions = (memoryBlock: string): string => {
      if (!memoryBlock.trim()) {
        return "No stored memory matched this question. Say so only if none of the facts you were given answer it. Do not invent a person, role, or date.";
      }
      return [
        "Stored memory was retrieved before you answer. These are facts you remember.",
        "If one of them answers the question, say that fact plainly.",
        "Do not say something is unrecorded when it appears here.",
        clipAppend(memoryBlock),
      ].join("\n");
    };

    const answerWithMemory = async (
      text: string,
      source: "voice" | "text",
      extraInstructions = "",
    ): Promise<void> => {
      if (recallInFlight.has(text)) return;
      recallInFlight.add(text);
      try {
        const { memoryBlock, spoken } = await enrichUserTurn(text, source);
        if (closed || spoken) return;
        const instructions = [extraInstructions.trim(), recallInstructions(memoryBlock)]
          .filter(Boolean)
          .join("\n\n");
        session.generateReply({
          userInput: text,
          inputModality: "text",
          instructions,
        });
      } catch (err) {
        console.error("[voice:live] generateReply after memory failed:", err);
      } finally {
        setTimeout(() => recallInFlight.delete(text), 3_000);
      }
    };

    const liveListenInstructions = (): string =>
      `${voiceInstructions}\n\n${buildNvcLiveListenInstructions()}`;

    const applyNvcCommand = (command: Extract<UiCommand, { type: "nvc" }>): void => {
      if (closed) return;
      void (async () => {
        try {
          if (command.action === "help") {
            if (!(nvcPractice?.active && nvcPractice.mode === "live")) return;
            const heard = (command.topic?.trim() || lastNvcHeard).trim();
            try {
              session.interrupt();
            } catch {
              /* ignore */
            }
            if (!heard) {
              nvcLiveHelping = true;
              session.generateReply({
                inputModality: "text",
                instructions: "Say only: I haven't caught a line yet. Then stop.",
              });
              return;
            }
            const help = buildNvcLiveHelpInstructions(heard);
            nvcLiveHelping = true;
            await agent.updateInstructions(`${voiceInstructions}\n\n${help}`);
            session.generateReply({ inputModality: "text", instructions: help });
            console.log(`[voice:live] NVC live help for: "${heard.slice(0, 160)}"`);
            return;
          }

          if (command.action === "end") {
            if (nvcPractice?.mode === "live") {
              nvcPractice = null;
              lastNvcHeard = "";
              lastNvcHelpSpoken = "";
              nvcLiveHelping = false;
              try {
                session.interrupt();
              } catch {
                /* ignore */
              }
              await restoreVoiceInstructions?.();
              console.log("[voice:live] NVC live ended");
              return;
            }
            if (!nvcPractice?.active) {
              session.generateReply({
                inputModality: "text",
                instructions:
                  "Devon asked to end NVC practice, but none is active. Say briefly that you are ready whenever they want to start.",
              });
              return;
            }
            const debrief = buildNvcDebriefInstructions(nvcPractice);
            await agent.updateInstructions(`${voiceInstructions}\n\n${debrief}`);
            try {
              session.interrupt();
            } catch {
              /* ignore */
            }
            session.generateReply({ inputModality: "text", instructions: debrief });
            console.log("[voice:live] NVC practice ending — debrief");
            return;
          }

          const config = normalizeNvcConfig({
            mode: command.mode ?? nvcPractice?.mode,
            heat: command.heat ?? nvcPractice?.heat,
            beginner: command.beginner ?? nvcPractice?.beginner,
            topic: command.topic ?? nvcPractice?.topic ?? "",
            topicSource: command.topicSource ?? nvcPractice?.topicSource,
          });

          if (command.action === "configure") {
            nvcPractice = {
              ...config,
              active: Boolean(nvcPractice?.active),
              startedAt: nvcPractice?.startedAt ?? new Date().toISOString(),
            };
            console.log(
              `[voice:live] NVC configure mode=${config.mode} heat=${config.heat} beginner=${config.beginner} topic=${config.topic || "(invent)"}`,
            );
            return;
          }

          nvcPractice = {
            ...config,
            active: true,
            startedAt: new Date().toISOString(),
          };
          if (config.mode === "live") {
            lastNvcHeard = "";
            lastNvcHelpSpoken = "";
            nvcLiveHelping = false;
            await agent.updateInstructions(liveListenInstructions());
            try {
              session.interrupt();
            } catch {
              /* ignore */
            }
            console.log("[voice:live] NVC live listening");
            return;
          }
          const practice = buildNvcPracticeInstructions(config);
          const opening = buildNvcOpeningInstructions(config);
          await agent.updateInstructions(`${voiceInstructions}\n\n${practice}`);
          try {
            session.interrupt();
          } catch {
            /* ignore */
          }
          session.generateReply({ inputModality: "text", instructions: opening });
          console.log(
            `[voice:live] NVC practice start mode=${config.mode} heat=${config.heat} beginner=${config.beginner} topic=${config.topic || "(invent)"}`,
          );
        } catch (err) {
          console.error("[voice:live] NVC practice command failed:", err);
        }
      })();
    };

    session.on(voice.AgentSessionEventTypes.UserInputTranscribed, (ev) => {
      if (closed || !ev.transcript.trim()) return;
      const text = ev.transcript.trim();
      if (heardOwnVoice(text)) {
        console.log(`[voice:live] echo ignored: ${text.slice(0, 120)}`);
        return;
      }

      // HUD first — never block speech / enrichment on data-channel publish.
      ui.publishUser(text, ev.isFinal ? "final" : "partial");

      if (!ev.isFinal) {
        research.noteUserPartial();
        return;
      }
      if (nvcPractice?.active && nvcPractice.mode === "live") {
        if (!nvcHeardIsHelpEcho(text, lastNvcHelpSpoken)) lastNvcHeard = text;
        if (!nvcLiveHelping) {
          try {
            session.interrupt();
          } catch {
            /* keep the overheard line from turning into a reply */
          }
        }
        return;
      }
      research.onUserTurn(text);
      lastAcceptedUser = text;
      try {
        session.interrupt();
      } catch {
        /* the automatic reply may not have started */
      }
      const nvcIntent = parseNvcVoiceCommand(text);
      if (nvcIntent) {
        void enrichUserTurn(text);
        applyNvcCommand(
          nvcIntent.action === "end"
            ? { type: "nvc", action: "end" }
            : {
                type: "nvc",
                action: "start",
                mode: nvcIntent.config.mode,
                heat: nvcIntent.config.heat,
                beginner: nvcIntent.config.beginner,
                topic: nvcIntent.config.topic,
                topicSource: nvcIntent.config.topicSource,
              },
        );
        return;
      }
      void answerWithMemory(text, "voice");
    });

    session.on(voice.AgentSessionEventTypes.ConversationItemAdded, (ev) => {
      if (closed) return;
      const item = ev.item;
      if (!item || typeof item !== "object") return;
      const msg = item as {
        role?: string;
        textContent?: string;
        content?: unknown;
      };
      if (msg.role !== "assistant") return;
      const text = (msg.textContent ?? String(msg.content ?? "")).trim();
      if (!text) return;
      if (nvcPractice?.active && nvcPractice.mode === "live") lastNvcHelpSpoken = text;
      research.noteAssistantText(text);

      // Fallback caption if GPT-Live deltas were sparse.
      if (!assistantAcc || text.length > assistantAcc.length) {
        if (!assistantAcc) ui.beginCaption("");
        assistantAcc = text;
        ui.revealCaption(text);
      }

      void brain.memory
        .commitTurn({
          profileId: brain.profileId,
          sessionId: brain.sessionId,
          turnId: `turn_${Date.now().toString(36)}`,
          role: "assistant",
          text,
          metadata: { stack: "gpt-live", jobId: ctx.job.id },
        })
        .catch((err) => console.error("[voice:live] commitTurn (assistant) failed:", err));
      void appendConversationTurn({
        role: "assistant",
        text,
        source: lastUserSource,
        stack: "live",
      }).catch((err) => console.error("[voice:live] conversation history (assistant) failed:", err));
    });

    await ctx.connect();

    /** Typed chat arrives on `alfred.control` and LiveKit `lk.chat`. */
    let sessionReady = false;
    const pendingTyped: Array<{ text: string; context?: string }> = [];
    let lastTyped = { text: "", at: 0 };

    const submitTypedText = (text: string, context?: string): void => {
      if (closed) return;
      const now = Date.now();
      if (text === lastTyped.text && now - lastTyped.at < 1_500 && !context) return;
      lastTyped = { text, at: now };
      if (!sessionReady) {
        pendingTyped.push({ text, context });
        return;
      }
      ui.publishUser(text, "final");
      research.onUserTurn(text);
      try {
        session.interrupt();
      } catch (err) {
        console.warn("[voice:live] interrupt before typed reply failed:", err);
      }
      const meeting = context?.trim() ? meetingAsideBlock(clipMeetingContext(context)) : "";
      void (async () => {
        if (meeting) {
          try {
            await agent.updateInstructions(`${voiceInstructions}\n\n${meeting}`);
          } catch (err) {
            console.warn("[voice:live] meeting context instructions failed:", err);
          }
        }
        const meetingInstructions = meeting
          ? "Answer only the question they just asked about the meeting. The transcript is in your instructions. Do not recite it."
          : "";
        await answerWithMemory(text, "text", meetingInstructions);
        console.log(
          `[voice:live] typed turn (${text.length} chars${meeting ? `, meeting ${meeting.length} chars` : ""})`,
        );
      })();
    };

    ctx.room.on(
      RoomEvent.DataReceived,
      (payload: Uint8Array, participant?: RemoteParticipant, _kind?: unknown, topic?: string) => {
        if (closed) return;
        if (!topic || topic === "alfred.control") {
          console.log(
            `[voice:live] control packet topic=${topic ?? "(none)"} from=${participant?.identity ?? "?"} bytes=${payload.byteLength}`,
          );
        }
        handleLiveControlPayload(payload, topic, {
          onText: submitTypedText,
          onMemoryScope: (scope) => {
            void import("./memory-scope.js").then(({ setVoiceMemoryScope }) => setVoiceMemoryScope(scope));
          },
          onNvc: applyNvcCommand,
          onStop: () => {
            try {
              session.interrupt();
            } catch (err) {
              console.warn("[voice:live] interrupt (stop) failed:", err);
            }
          },
          onMute: (muted) => {
            const duplex = duplexSession();
            if (!duplex) return;
            try {
              if (muted) duplex.muteInput();
              else duplex.unmuteInput();
            } catch (err) {
              console.warn("[voice:live] muteInput failed:", err);
            }
          },
        });
      },
    );

    try {
      ctx.room.registerTextStreamHandler("lk.chat", (reader, info) => {
        void reader
          .readAll()
          .then((raw) => {
            const text = raw.trim();
            if (!text) return;
            console.log(`[voice:live] lk.chat from ${info.identity} (${text.length} chars)`);
            submitTypedText(text);
          })
          .catch((err) => console.warn("[voice:live] lk.chat read failed:", err));
      });
    } catch (err) {
      console.warn("[voice:live] lk.chat handler not registered:", err);
    }

    const robotRoom = isRobotLiveRoom(ctx.room.name);
    const phoneIdentity = await waitForTalkingPhone(ctx.room);
    if (!phoneIdentity) {
      console.warn(
        "[voice:live] no Talk mic in the room (phone / desktop / AlfredBot) — leaving so we do not bind a silent peer",
      );
      ctx.shutdown("no_phone_audio");
      return;
    }

    sessionPolicy.companion = isCompanionVoiceIdentity(phoneIdentity);
    if (sessionPolicy.companion) {
      console.log(`[voice:live] ${phoneIdentity} — briefing and headlines stay off`);
      const companionInstructions = [
        await buildLiveVoiceInstructions(brain, { companion: true, prelude }),
        liveVoice.instruction ? `Speak in this voice: ${liveVoice.instruction}` : "",
      ]
        .filter(Boolean)
        .join("\n\n");
      await agent.updateInstructions(companionInstructions).catch((err) => {
        console.warn("[voice:live] companion instructions failed:", err);
      });
    }

    await session.start({
      agent,
      room: ctx.room,
      inputOptions: {
        participantIdentity: phoneIdentity,
        noiseCancellation: selfVoice.input,
        // Unique Talk rooms end when the caller leaves. Robot rooms stay up
        // through a rematch flicker; hangup deletes the room.
        closeOnDisconnect: !robotRoom,
        // We register `lk.chat` ourselves so typed turns share submitTypedText.
        textEnabled: false,
      },
      outputOptions: {
        // Prefer immediate caption deltas for Alfred HUD; audio stays on GPT-Live.
        syncTranscription: false,
      },
    });

    const playback = session.output.audio;
    if (playback) {
      const play = playback.captureFrame.bind(playback);
      const stop = playback.clearBuffer.bind(playback);
      playback.captureFrame = async (frame) => {
        selfVoice.hearOwnVoice(frame);
        return play(frame);
      };
      playback.clearBuffer = () => {
        selfVoice.interrupted();
        stop();
      };
    }

    sessionReady = true;
    for (const queued of pendingTyped.splice(0)) submitTypedText(queued.text, queued.context);

    if (robotRoom) {
      watchRobotPhone(ctx.room, session, phoneIdentity, () => {
        ctx.shutdown("phone_left");
      });
    }

    console.log(
      `[voice:live] online agentName=${LIVE_AGENT_NAME} identity=${ctx.room.localParticipant?.identity ?? LIVE_IDENTITY} room=${ctx.room.name} phone=${phoneIdentity}`,
    );
  },
});

cli.runApp(
  new ServerOptions({
    agent: fileURLToPath(import.meta.url),
    agentName: LIVE_AGENT_NAME,
    requestFunc: async (req: JobRequest) => {
      console.log(
        `[voice:live] job request id=${req.id} room=${req.room?.name ?? "?"} agent=${req.agentName}`,
      );
      await req.accept("ALFRED", LIVE_IDENTITY, "gpt-live");
    },
  }),
);

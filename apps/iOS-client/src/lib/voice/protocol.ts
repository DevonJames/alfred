/**
 * LiveKit data-channel protocol (voice guide §8).
 *
 * The Mac's voice agent publishes two reliable topics: `alfred.caption` for
 * what Alfred is saying and `alfred.user` for live STT of what you said. Both
 * arrive as UTF-8 JSON on a WebRTC data channel, which means the bytes are
 * untrusted in the ordinary way — a malformed frame must never take down the
 * call, so every parse returns null rather than throwing.
 *
 * These are pure functions on purpose: they are the half of voice that can be
 * exercised without a LiveKit room.
 */

export const CAPTION_TOPIC = "alfred.caption";
export const USER_TOPIC = "alfred.user";
export const CONTROL_TOPIC = "alfred.control";

/** The Mac's voice agent joins under this identity unless LIVEKIT_IDENTITY says otherwise. */
export const AGENT_IDENTITY = "alfred-agent";

/** Matches desktop voice-client / packages/core media-port. */
export type UiLayout = "voice" | "chat";

export type UiCommand =
  | { type: "layout"; layout: UiLayout }
  | { type: "dictate"; active: boolean }
  | {
      type: "text";
      text: string;
      speak?: boolean;
      context?: string;
      modelId?: string;
      memoryScope?: { projectId?: string; mode?: "global" | "none" };
    }
  | { type: "model"; modelId: string }
  | { type: "memory-scope"; memoryScope?: { projectId?: string; mode?: "global" | "none" } }
  | { type: "stop" }
  | { type: "mute"; muted: boolean }
  | {
      type: "nvc";
      action: "start" | "end" | "configure" | "help";
      mode?: "coach-demo" | "me-practice" | "live";
      heat?: "mild" | "warm" | "hot";
      beginner?: boolean;
      topic?: string;
      topicSource?: "user" | "alfred";
    };

/** Encode an `alfred.control` payload for LiveKit publishData. */
export function encodeControlCommand(command: UiCommand): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      v: 1,
      channel: CONTROL_TOPIC,
      ...command,
      atMs: Date.now(),
    })
  );
}

export interface NvcRubricDisplay {
  when: string;
  mode: "coach-demo" | "me-practice";
  heat: "mild" | "warm" | "hot";
  topic: string;
  overall: number;
  scores: Array<{ id: string; label: string; score: number; note: string }>;
  summary: string;
  markdown: string;
}

export interface CaptionMessage {
  channel: typeof CAPTION_TOPIC;
  /** start = new utterance, reveal = more of it is spoken, end = finished. */
  type: "start" | "reveal" | "end";
  text: string;
  reason: string | null;
  atMs: number | null;
  layout?: "briefing" | "nvc-rubric" | null;
  nvcDisplay?: NvcRubricDisplay | null;
}

export interface UserTranscriptMessage {
  channel: typeof USER_TOPIC;
  type: "partial" | "final";
  text: string;
  atMs: number | null;
}

export type VoiceMessage = CaptionMessage | UserTranscriptMessage;

function asRecord(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function asMillis(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Decode one data frame.
 *
 * `topic` is what the transport labelled the frame. The reference browser
 * client tries both parsers when the topic is missing, because some LiveKit
 * versions don't deliver it — so an absent topic means "trust the payload's own
 * `channel`", while a present topic must agree with it.
 */
export function parseVoiceMessage(raw: string, topic?: string | null): VoiceMessage | null {
  const body = asRecord(raw);
  if (!body) return null;

  const channel = typeof body.channel === "string" ? body.channel : topic ?? null;
  if (!channel) return null;
  // A frame claiming to be a caption while riding the user topic is a bug
  // somewhere upstream; dropping it is safer than showing Alfred's words as
  // the user's own.
  if (topic && channel !== topic) return null;

  const text = typeof body.text === "string" ? body.text : "";
  const type = typeof body.type === "string" ? body.type : "";
  const atMs = asMillis(body.atMs);

  if (channel === CAPTION_TOPIC) {
    if (type !== "start" && type !== "reveal" && type !== "end") return null;
    const layout = body.layout === "briefing" || body.layout === "nvc-rubric" ? body.layout : null;
    const nvcDisplay =
      layout === "nvc-rubric" && body.display && typeof body.display === "object"
        ? (body.display as NvcRubricDisplay)
        : null;
    return {
      channel: CAPTION_TOPIC,
      type,
      text,
      reason: typeof body.reason === "string" ? body.reason : null,
      atMs,
      layout,
      nvcDisplay,
    };
  }

  if (channel === USER_TOPIC) {
    if (type !== "partial" && type !== "final") return null;
    return { channel: USER_TOPIC, type, text, atMs };
  }

  return null;
}

/** Convenience for transports that hand over raw bytes. */
export function decodeVoiceFrame(payload: Uint8Array, topic?: string | null): VoiceMessage | null {
  let raw: string;
  try {
    raw = new TextDecoder().decode(payload);
  } catch {
    return null;
  }
  return parseVoiceMessage(raw, topic);
}

/**
 * The caption HUD state (§8). `reveal` carries the prefix spoken so far, and
 * the guide requires that prefix to be monotonic — a late or reordered frame
 * must not make the caption jump backwards mid-sentence.
 */
export interface CaptionState {
  /** Full text of the current utterance, as announced by `start`. */
  text: string;
  /** How much of it has been spoken. */
  revealed: number;
  speaking: boolean;
}

export const IDLE_CAPTION: CaptionState = { text: "", revealed: 0, speaking: false };

/** Same spoken reply growing, or an earlier prefix of it republished. */
function sameUtterance(prev: string, next: string): boolean {
  const a = prev.trim();
  const b = next.trim();
  if (!a || !b) return false;
  return b.startsWith(a) || a.startsWith(b);
}

export function applyCaption(state: CaptionState, message: CaptionMessage): CaptionState {
  switch (message.type) {
    case "start": {
      const incoming = message.text;
      // GPT-Live opens a turn with an empty start, then reveals the growing
      // reply. A second empty start (tee + deltas, or a mid-reply append)
      // must not wipe the offer that was just tacked onto this utterance.
      if (!incoming.trim()) {
        if (state.text) return { ...state, speaking: true };
        return { text: "", revealed: 0, speaking: true };
      }
      if (sameUtterance(state.text, incoming)) {
        const text = incoming.length >= state.text.length ? incoming : state.text;
        return { text, revealed: Math.min(state.revealed, text.length), speaking: true };
      }
      return { text: incoming, revealed: 0, speaking: true };
    }
    case "reveal": {
      if (!message.text) return { ...state, speaking: true };
      if (!state.text || sameUtterance(state.text, message.text)) {
        const text = !state.text || message.text.length >= state.text.length ? message.text : state.text;
        const revealed = Math.max(state.revealed, Math.min(message.text.length, text.length));
        return { text, revealed, speaking: true };
      }
      return { text: message.text, revealed: message.text.length, speaking: true };
    }
    case "end": {
      const full = message.text || state.text;
      const completed =
        !message.reason || message.reason === "complete" || message.reason === "end";
      return {
        text: full,
        // Interrupted / ui_stop must not snap the HUD to the unread tail.
        revealed: completed ? full.length : Math.min(state.revealed, full.length),
        speaking: false,
      };
    }
  }
}

/** The visible caption line: everything spoken so far, never more than exists. */
export function revealedText(state: CaptionState): string {
  return state.text.slice(0, Math.min(state.revealed, state.text.length));
}

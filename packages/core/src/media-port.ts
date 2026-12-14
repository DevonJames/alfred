import type { AudioFrame, VadSignal } from "@alfred/contracts";

/** Live caption events for remote UI (LiveKit data channel, etc.). */
export type AssistantCaptionEvent =
  | { type: "start"; text: string; layout?: "briefing" | "nvc-rubric"; display?: unknown }
  | { type: "reveal"; text: string }
  | { type: "end"; reason?: string };

/** User mic STT for remote UI. */
export type UserTranscriptEvent =
  { type: "partial"; text: string } | { type: "final"; text: string };

export type UiLayout = "voice" | "chat";

/** Inbound UI commands from a voice client (LiveKit data topic `alfred.control`). */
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
  /** Cut assistant TTS / in-flight speak immediately (no new user turn). */
  | { type: "stop" }
  /** Client muted its mic — stop listening without ending the session. */
  | { type: "mute"; muted: boolean }
  /** Nonviolent Communication practice start/end/configure, or Live Help. */
  | {
      type: "nvc";
      action: "start" | "end" | "configure" | "help";
      mode?: "coach-demo" | "me-practice" | "live";
      heat?: "mild" | "warm" | "hot";
      beginner?: boolean;
      topic?: string;
      topicSource?: "user" | "alfred";
    };

/**
 * Media transport boundary. LiveKit implements this; core never imports LiveKit.
 */
export interface MediaPort {
  /** Subscribe to inbound mic PCM frames. */
  onAudioFrame(handler: (frame: AudioFrame) => void): () => void;
  /** Subscribe to local/client VAD for immediate barge-in (not turn policy). */
  onVad(handler: (signal: VadSignal) => void): () => void;
  /** Publish assistant PCM to the room. */
  playPcm(frame: AudioFrame): Promise<void>;
  /** Immediately stop / duck assistant playback (stays stopped until resumePlayback). */
  stopPlayback(reason?: string): Promise<void>;
  /** Allow playPcm again after a barge-in stop. */
  resumePlayback(): void | Promise<void>;
  /** Broadcast what the assistant is saying (optional transport feature). */
  publishCaption(event: AssistantCaptionEvent): Promise<void>;
  /** Broadcast what the user said (STT), for the client HUD. */
  publishUserTranscript(event: UserTranscriptEvent): Promise<void>;
  /** Subscribe to inbound UI commands (layout / dictate / typed text). */
  onUiCommand(handler: (command: UiCommand) => void): () => void;
}

/** No-op media port for text-only sessions and unit tests. */
export class NullMediaPort implements MediaPort {
  onAudioFrame(): () => void {
    return () => {};
  }
  onVad(): () => void {
    return () => {};
  }
  async playPcm(): Promise<void> {}
  async stopPlayback(): Promise<void> {}
  resumePlayback(): void {}
  async publishCaption(): Promise<void> {}
  async publishUserTranscript(): Promise<void> {}
  onUiCommand(): () => void {
    return () => {};
  }
}

const CONTROL_CHANNEL = "alfred.control";

function scopeFromRaw(
  raw: { projectId?: string; mode?: string } | undefined,
): { projectId?: string; mode?: "global" | "none" } | undefined {
  if (!raw) return undefined;
  const projectId = typeof raw.projectId === "string" ? raw.projectId.trim() : "";
  if (projectId) return { projectId };
  return { mode: raw.mode === "none" ? "none" : "global" };
}

/** Parse an `alfred.control` data payload. Returns undefined if the packet is not a command. */
export function parseUiCommand(data: Uint8Array, topic?: string | null): UiCommand | undefined {
  if (topic && topic !== CONTROL_CHANNEL) return undefined;
  try {
    const raw = JSON.parse(new TextDecoder().decode(data)) as {
      channel?: string;
      type?: string;
      layout?: string;
      active?: boolean;
      muted?: boolean;
      text?: string;
      speak?: boolean;
      context?: string;
      modelId?: string;
      memoryScope?: { projectId?: string; mode?: string };
      action?: string;
      mode?: string;
      heat?: string;
      beginner?: unknown;
      topic?: string;
      topicSource?: string;
    };
    if (raw.channel && raw.channel !== CONTROL_CHANNEL) return undefined;
    if (raw.type === "layout" && (raw.layout === "voice" || raw.layout === "chat")) {
      return { type: "layout", layout: raw.layout };
    }
    if (raw.type === "dictate" && typeof raw.active === "boolean") {
      return { type: "dictate", active: raw.active };
    }
    if (raw.type === "stop") {
      return { type: "stop" };
    }
    if (raw.type === "mute" && typeof raw.muted === "boolean") {
      return { type: "mute", muted: raw.muted };
    }
    if (raw.type === "model" && typeof raw.modelId === "string" && raw.modelId.trim()) {
      return { type: "model", modelId: raw.modelId.trim() };
    }
    if (raw.type === "memory-scope") {
      return { type: "memory-scope", memoryScope: scopeFromRaw(raw.memoryScope) };
    }
    if (
      raw.type === "nvc" &&
      (raw.action === "start" ||
        raw.action === "end" ||
        raw.action === "configure" ||
        raw.action === "help")
    ) {
      const mode =
        raw.mode === "coach-demo" || raw.mode === "me-practice" || raw.mode === "live"
          ? raw.mode
          : undefined;
      const heat = raw.heat === "mild" || raw.heat === "warm" || raw.heat === "hot" ? raw.heat : undefined;
      const beginner = typeof raw.beginner === "boolean" ? raw.beginner : undefined;
      const topic = typeof raw.topic === "string" ? raw.topic.trim() : "";
      const topicSource =
        raw.topicSource === "user" || raw.topicSource === "alfred"
          ? raw.topicSource
          : topic
            ? "user"
            : undefined;
      return {
        type: "nvc",
        action: raw.action,
        ...(mode ? { mode } : {}),
        ...(heat ? { heat } : {}),
        ...(beginner !== undefined ? { beginner } : {}),
        ...(topic ? { topic } : {}),
        ...(topicSource ? { topicSource } : {}),
      };
    }
    if (raw.type === "text" && typeof raw.text === "string") {
      const context = typeof raw.context === "string" ? raw.context.trim() : "";
      const modelId = typeof raw.modelId === "string" ? raw.modelId.trim() : "";
      const memoryScope = scopeFromRaw(raw.memoryScope);
      return {
        type: "text",
        text: raw.text,
        speak: raw.speak === true,
        ...(context ? { context } : {}),
        ...(modelId ? { modelId } : {}),
        ...(memoryScope ? { memoryScope } : {}),
      };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

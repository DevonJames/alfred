import type { Room } from "livekit-client";

export type UiLayout = "voice" | "chat";

export type UiCommand =
  | { type: "layout"; layout: UiLayout }
  | { type: "dictate"; active: boolean }
  | {
      type: "text";
      text: string;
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

const CHANNEL = "alfred.control";

/** Publish a UI command to the voice agent over LiveKit. */
export async function publishControl(room: Room | undefined, command: UiCommand): Promise<void> {
  if (!room) return;
  const payload = new TextEncoder().encode(
    JSON.stringify({
      v: 1,
      channel: CHANNEL,
      ...command,
      atMs: Date.now(),
    }),
  );
  await room.localParticipant.publishData(payload, {
    reliable: true,
    topic: CHANNEL,
  });
  // GPT-Live's worker also listens on LiveKit's text stream (`lk.chat`).
  if (command.type === "text") {
    try {
      await room.localParticipant.sendText(command.text, { topic: "lk.chat" });
    } catch (err) {
      console.warn("[voice-client] lk.chat sendText failed", err);
    }
  }
}

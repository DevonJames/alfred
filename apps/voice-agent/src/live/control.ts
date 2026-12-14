import { parseUiCommand, type UiCommand } from "@alfred/core";

/** Callbacks for inbound `alfred.control` packets on the GPT-Live worker. */
export type LiveControlHandlers = {
  onText: (text: string, context?: string) => void;
  onStop?: () => void;
  onMute?: (muted: boolean) => void;
  onModel?: (modelId: string) => void;
  onMemoryScope?: (scope: { projectId?: string; mode?: "global" | "none" }) => void;
  onNvc?: (command: Extract<UiCommand, { type: "nvc" }>) => void;
};

/** Dispatch a parsed UI command. Layout/dictate are client-side on this stack. */
export function applyLiveUiCommand(command: UiCommand, handlers: LiveControlHandlers): boolean {
  if (command.type === "memory-scope") {
    if (command.memoryScope) handlers.onMemoryScope?.(command.memoryScope);
    return true;
  }
  if (command.type === "text") {
    const text = command.text.trim();
    if (!text) return false;
    if (command.memoryScope) handlers.onMemoryScope?.(command.memoryScope);
    handlers.onText(text, command.context);
    return true;
  }
  if (command.type === "stop") {
    handlers.onStop?.();
    return true;
  }
  if (command.type === "mute") {
    handlers.onMute?.(command.muted);
    return true;
  }
  if (command.type === "model") {
    handlers.onModel?.(command.modelId);
    return true;
  }
  if (command.type === "nvc") {
    handlers.onNvc?.(command);
    return true;
  }
  return false;
}

/** Parse a LiveKit data payload and dispatch if it is an `alfred.control` command. */
export function handleLiveControlPayload(
  payload: Uint8Array,
  topic: string | undefined | null,
  handlers: LiveControlHandlers,
): boolean {
  const command = parseUiCommand(payload, topic);
  if (!command) return false;
  return applyLiveUiCommand(command, handlers);
}

import { describe, expect, it } from "vitest";
import { isRunningChatLlm } from "./client.js";

describe("Talk model menu", () => {
  it("includes a loaded chat model", () => {
    expect(isRunningChatLlm({ id: "Qwen3.6-35B-A3B-4bit", name: "mlx-community/Qwen3.6-35B-A3B-4bit", running: true })).toBe(true);
  });

  it("skips models that are installed but not started", () => {
    expect(isRunningChatLlm({ id: "Qwen3.8-27B-4bit", running: false })).toBe(false);
  });

  it("skips speech models even when they are loaded", () => {
    expect(isRunningChatLlm({ id: "mlx-community/whisper-large-v3-mlx-4bit", running: true })).toBe(false);
    expect(isRunningChatLlm({ id: "Qwen3-TTS-12Hz-1.7B-Base", name: "Qwen/Qwen3-TTS-12Hz-1.7B-Base", running: true })).toBe(false);
  });
});

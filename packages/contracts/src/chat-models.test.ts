import { describe, expect, it } from "vitest";
import {
  CHAT_MODELS,
  DEFAULT_CHAT_MODEL_ID,
  formatChatModelOption,
  formatContextWindow,
  orderLlmProviders,
  resolveChatModelId,
} from "./chat-models.js";

describe("chat model catalog", () => {
  it("lists OpenAI and xAI models with reasoning + context labels", () => {
    const labels = CHAT_MODELS.map(formatChatModelOption);
    expect(labels).toEqual([
      "GPT-5.6 Luna (reasoning, 1.05M)",
      "GPT-5.6 Terra (reasoning, 1.05M)",
      "GPT-5.6 Sol (reasoning, 1.05M)",
      "Grok 4.6 (reasoning, 500K)",
      "Grok 4 Fast Reasoning (reasoning, 2M)",
      "Venice Uncensored 1.2 (standard, 128K)",
      "GLM 5.3 Flash Uncensored (reasoning, 1M)",
      "DeepSeek V4.1 Flash Uncensored (reasoning, 1M)",
      "Qwen 3.6 Plus (reasoning, 1M)",
    ]);
  });

  it("formats compact context windows", () => {
    expect(formatContextWindow(128_000)).toBe("128K");
    expect(formatContextWindow(1_050_000)).toBe("1.05M");
    expect(formatContextWindow(2_000_000)).toBe("2M");
  });

  it("falls back to Terra for unknown ids and keeps a local id", () => {
    expect(resolveChatModelId(undefined)).toBe(DEFAULT_CHAT_MODEL_ID);
    expect(resolveChatModelId("nope")).toBe(DEFAULT_CHAT_MODEL_ID);
    expect(resolveChatModelId("grok-4.6")).toBe("grok-4.6");
    expect(resolveChatModelId("local:gemma-3")).toBe("local:gemma-3");
  });

  it("puts the preferred LLM provider first", () => {
    expect(orderLlmProviders(["llm.openai.terra", "llm.xai.grok"], "llm.xai.grok")).toEqual([
      "llm.xai.grok",
      "llm.openai.terra",
    ]);
  });
});

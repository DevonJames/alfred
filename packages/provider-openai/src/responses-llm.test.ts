import { describe, expect, it } from "vitest";
import {
  classifyOpenAiFailure,
  mapResponsesEvent,
  resolvePreset,
  resolveRequestModel,
} from "./responses-llm.js";

describe("classifyOpenAiFailure", () => {
  it("maps credit exhaustion to unavailable (failover-eligible)", () => {
    expect(classifyOpenAiFailure("Error: credit_balance_exhausted")).toBe("unavailable");
    expect(classifyOpenAiFailure("insufficient_quota")).toBe("unavailable");
  });
});

describe("OpenAI Responses adapter helpers", () => {
  it("resolves conversational preset to terra + none", () => {
    expect(resolvePreset("conversational")).toEqual({
      model: "gpt-5.6-terra",
      effort: "none",
    });
  });

  it("resolves instant and deliberate presets", () => {
    expect(resolvePreset("instant").model).toBe("gpt-5.6-luna");
    expect(resolvePreset("deliberate")).toEqual({
      model: "gpt-5.6-terra",
      effort: "low",
    });
  });

  it("honors an OpenAI chat-catalog model id", () => {
    expect(resolveRequestModel({ model: "gpt-5.6-sol" }).model).toBe("gpt-5.6-sol");
    expect(resolveRequestModel({ model: "grok-4.6" }).model).toBe("gpt-5.6-terra");
  });

  it("maps function call items to tool_call chunks", () => {
    expect(
      mapResponsesEvent({
        type: "response.output_item.done",
        item: {
          type: "function_call",
          name: "delegate_task",
          arguments: '{"category":"research","taskDescription":"ingest my X notes"}',
        },
      }),
    ).toEqual({
      type: "tool_call",
      toolName: "delegate_task",
      toolArgs: { category: "research", taskDescription: "ingest my X notes" },
    });
  });

  it("maps text delta events to tokens", () => {
    expect(mapResponsesEvent({ type: "response.output_text.delta", delta: "Hi" })).toEqual({
      type: "token",
      text: "Hi",
    });
  });
});

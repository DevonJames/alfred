import { afterEach, describe, expect, it, vi } from "vitest";
import { useInferenceConfig, type InferenceConfig } from "@alfred/core";
import { completeChatIfLocal, hashEmbedTexts, LocalModelUnavailable } from "./chat.js";
import { assertCloudModelAllowed, LocalOnlyViolation } from "./cloud-guard.js";
import { LocalLlamaLLMProvider, stripThink } from "./local-llm.js";

const LOCAL: InferenceConfig = {
  mode: "local",
  baseUrl: "http://127.0.0.1:3000/intelligence/v1",
  model: "gemma",
  token: "",
  forcedByPrivacy: false,
};

afterEach(() => {
  useInferenceConfig(null);
  vi.unstubAllGlobals();
});

describe("local chat", () => {
  it("does not call the network in cloud mode", async () => {
    useInferenceConfig({ ...LOCAL, mode: "cloud" });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(completeChatIfLocal({ messages: [{ role: "user", content: "hi" }] })).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a cloud model host while local-only is on", () => {
    useInferenceConfig(LOCAL);
    expect(() => assertCloudModelAllowed("https://api.openai.com/v1/chat/completions")).toThrow(LocalOnlyViolation);
    expect(() => assertCloudModelAllowed("https://api.x.ai/v1/chat/completions")).toThrow(LocalOnlyViolation);
    expect(() => assertCloudModelAllowed("http://127.0.0.1:3000/intelligence/v1/chat/completions")).not.toThrow();
  });

  it("reads a streamed local completion", async () => {
    useInferenceConfig(LOCAL);
    const sse = new TextEncoder().encode(
      'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\ndata: {"choices":[{"delta":{"content":" there"}}]}\n\ndata: [DONE]\n\n',
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(sse, { headers: { "content-type": "text/event-stream" } })),
    );
    const provider = new LocalLlamaLLMProvider();
    const chunks = [];
    for await (const chunk of provider.generateStream({
      messages: [{ role: "user", content: "hi" }],
      model: "local:gemma",
    })) {
      chunks.push(chunk);
    }
    expect(chunks).toEqual([
      { type: "token", text: "Hello" },
      { type: "token", text: " there" },
      { type: "done" },
    ]);
  });

  it("reports a missing model instead of calling the cloud", async () => {
    useInferenceConfig({ ...LOCAL, baseUrl: "", model: "" });
    await expect(completeChatIfLocal({ messages: [{ role: "user", content: "hi" }] })).rejects.toBeInstanceOf(
      LocalModelUnavailable,
    );
  });

  it("hides think blocks from the spoken reply", () => {
    const state = { inside: false };
    expect(stripThink(state, "Hello <think>secret")).toBe("Hello ");
    expect(stripThink(state, " still</think> there")).toBe(" there");
  });

  it("builds stable local embeddings", () => {
    const [a] = hashEmbedTexts(["wine at Sarah's"]);
    const [b] = hashEmbedTexts(["wine at Sarah's"]);
    expect(a).toEqual(b);
    expect(a).toHaveLength(256);
  });
});

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LOCAL_LLM_PROVIDER_ID } from "@alfred/contracts";
import {
  isLocalOnly,
  selectLlmProviderIds,
  useInferenceConfig,
  writeInferenceConfig,
  type InferenceConfig,
} from "./inference-policy.js";

const CLOUD: InferenceConfig = {
  mode: "cloud",
  baseUrl: "",
  model: "",
  token: "",
  forcedByPrivacy: false,
};

afterEach(() => {
  useInferenceConfig(null);
  delete process.env.ALFRED_INFERENCE_PATH;
});

describe("inference policy", () => {
  it("keeps cloud failover and still prefers a selected local provider", () => {
    useInferenceConfig(CLOUD);
    expect(selectLlmProviderIds(["llm.openai.terra", "llm.xai.grok"], "llm.xai.grok")).toEqual([
      "llm.xai.grok",
      "llm.openai.terra",
    ]);
    expect(
      selectLlmProviderIds(
        ["llm.openai.terra", LOCAL_LLM_PROVIDER_ID],
        LOCAL_LLM_PROVIDER_ID,
      ),
    ).toEqual([LOCAL_LLM_PROVIDER_ID, "llm.openai.terra"]);
  });

  it("drops every cloud provider in local-only mode", () => {
    useInferenceConfig({ ...CLOUD, mode: "local", model: "gemma" });
    expect(isLocalOnly()).toBe(true);
    expect(selectLlmProviderIds(["llm.openai.terra", "llm.xai.grok"], "llm.openai.terra")).toEqual([
      LOCAL_LLM_PROVIDER_ID,
    ]);
  });

  it("round-trips the config file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "alfred-inference-"));
    process.env.ALFRED_INFERENCE_PATH = join(dir, "inference.json");
    await writeInferenceConfig({
      mode: "local",
      baseUrl: "http://127.0.0.1:3000/intelligence/v1",
      model: "gemma",
      token: "",
      forcedByPrivacy: true,
    });
    useInferenceConfig(null);
    const raw = JSON.parse(await readFile(process.env.ALFRED_INFERENCE_PATH, "utf8")) as InferenceConfig;
    expect(raw.mode).toBe("local");
    expect(raw.model).toBe("gemma");
    expect(raw.forcedByPrivacy).toBe(true);
    await rm(dir, { recursive: true, force: true });
  });
});

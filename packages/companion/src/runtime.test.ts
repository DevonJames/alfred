import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { LLMProvider, LlmGenerateRequest, LlmStreamChunk } from "@alfred/contracts";
import { createCompanion } from "./runtime.js";
import { companionInstructions } from "./profiles.js";

function scriptedLlm(reply: string): LLMProvider & { last?: LlmGenerateRequest } {
  const provider: LLMProvider & { last?: LlmGenerateRequest } = {
    manifest: {
      id: "llm.test",
      displayName: "Test",
      kind: "llm",
      version: "0.1.0",
      capabilities: ["chat"],
    },
    async healthCheck() {
      return { providerId: "llm.test", status: "healthy", checkedAt: new Date().toISOString() };
    },
    async *generateStream(request: LlmGenerateRequest): AsyncIterable<LlmStreamChunk> {
      provider.last = request;
      yield { type: "token", text: reply };
    },
  };
  return provider;
}

describe("companion runtime", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    dirs.length = 0;
  });

  it("speaks as MIRA, keeps the ship snapshot in the prompt, and stores memory", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "alfred-companion-"));
    dirs.push(dataDir);
    const llm = scriptedLlm("Hold the safe route.");
    const mira = await createCompanion({ profile: "mira", dataDir, llm, voiceId: "voice-mira" });

    expect(mira.profile.displayName).toBe("MIRA");
    expect(mira.voiceId).toBe("voice-mira");
    expect(companionInstructions("mira")).not.toContain("delegate_task");
    const soul = await readFile(path.join(mira.personaDir, "SOUL.md"), "utf8");
    expect(soul).toContain("You are MIRA");

    mira.setSituation("Fuel is low. Vesta Dock is forty minutes off the safe route.");
    const spoken = await mira.say("What should we do?");
    expect(spoken).toBe("Hold the safe route.");
    const prompt = llm.last?.messages.map((message) => message.content).join("\n") ?? "";
    expect(prompt).toContain("CURRENT SHIP");
    expect(prompt).toContain("Vesta Dock");

    await mira.remember("The vein under the tether is rich.", "Vein");
    const hits = await mira.search("vein");
    expect(hits.some((hit) => hit.text.includes("tether"))).toBe(true);
    await mira.close();
  });

  it("does not overwrite a persona that is already on disk", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "alfred-companion-"));
    const first = await createCompanion({ profile: "bash", dataDir, llm: scriptedLlm("Aye.") });
    const { writeFile } = await import("node:fs/promises");
    await writeFile(path.join(first.personaDir, "SOUL.md"), "custom soul\n", "utf8");
    const second = await createCompanion({ profile: "bash", dataDir, llm: scriptedLlm("Aye.") });
    const soul = await readFile(path.join(second.personaDir, "SOUL.md"), "utf8");
    expect(soul).toBe("custom soul\n");
  });
});

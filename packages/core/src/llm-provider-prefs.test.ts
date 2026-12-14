import { describe, expect, it } from "vitest";
import { orderedCloudLlmSlots } from "./llm-provider-prefs.js";

describe("orderedCloudLlmSlots", () => {
  it("puts the primary provider ahead of the secondary and skips a missing key", () => {
    const slots = orderedCloudLlmSlots(
      { provider: "venice", model: "venice-uncensored-1-2" },
      { provider: "openai", model: "gpt-5.6-sol" },
      { venice: "venice-key", openai: "openai-key" },
    );
    expect(slots.map((slot) => slot.providerId)).toEqual(["llm.venice", "llm.openai.terra"]);
    expect(slots[1]?.model).toBe("gpt-5.6-sol");
  });

  it("skips a secondary that repeats the primary provider", () => {
    const slots = orderedCloudLlmSlots(
      { provider: "xai", model: "grok-4.6" },
      { provider: "xai", model: "grok-4-fast-reasoning" },
      { xai: "xai-key" },
    );
    expect(slots).toHaveLength(1);
    expect(slots[0]?.model).toBe("grok-4.6");
  });
});

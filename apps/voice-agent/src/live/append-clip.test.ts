import { describe, expect, it } from "vitest";
import { chunkAppend, clipAppend, estimateAppendTokens } from "./append-clip.js";

describe("GPT-Live append clipping", () => {
  it("leaves short text alone", () => {
    expect(clipAppend("Ready when you are.")).toBe("Ready when you are.");
  });

  it("keeps clipped text under the token budget", () => {
    const long = Array.from({ length: 400 }, (_, i) => `Word${i}`).join(" ");
    const clipped = clipAppend(long, 450);
    expect(estimateAppendTokens(clipped)).toBeLessThanOrEqual(450);
    expect(clipped).toMatch(/truncated|…/);
  });

  it("splits long briefs into several under-budget chunks", () => {
    const sentences = Array.from(
      { length: 40 },
      (_, i) => `Finding number ${i} is that the estate dispute involved a different sale.`,
    ).join(" ");
    const chunks = chunkAppend(sentences, 200);
    expect(chunks.length).toBeGreaterThan(1);
    for (const part of chunks) {
      expect(estimateAppendTokens(part)).toBeLessThanOrEqual(200);
    }
  });
});

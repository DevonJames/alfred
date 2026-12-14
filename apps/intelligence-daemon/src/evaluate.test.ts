import { describe, expect, it } from "vitest";
import { estimateModelGiB, fitLabel, recommendQuant } from "./evaluate.js";
import { resolveInside } from "./paths.js";

describe("model fit", () => {
  it("expects a 7B Q4 model to be a few gigabytes", () => {
    const needed = estimateModelGiB(7, "Q4_K_M", 8192);
    expect(needed).toBeGreaterThan(3);
    expect(needed).toBeLessThan(8);
  });

  it("marks a model runnable only when memory covers it", () => {
    expect(fitLabel(16, 8)).toBe("perfect");
    expect(fitLabel(8, 10)).toBe("too_tight");
    expect(fitLabel(0, 8)).toBe("unknown");
  });

  it("steps down to Q4 when a larger quant will not fit", () => {
    const tight = recommendQuant(70, 24, 8192);
    expect(tight.quantization).toBe("Q4_K_M");
    const roomy = recommendQuant(7, 48, 8192);
    expect(roomy.fit === "perfect" || roomy.fit === "good" || roomy.fit === "runnable").toBe(true);
  });
});

describe("model paths", () => {
  it("stays inside the models root", () => {
    expect(resolveInside("/models", "gemma/model.gguf")).toBe("/models/gemma/model.gguf");
    expect(resolveInside("/models", "../etc/passwd")).toBeNull();
  });
});

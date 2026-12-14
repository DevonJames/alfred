import { describe, expect, it } from "vitest";
import { pcmToWav } from "./opening-speech.js";

describe("pcmToWav", () => {
  it("wraps pcm in a wav header", () => {
    const wav = pcmToWav(Buffer.alloc(8), 24000);
    expect(wav.subarray(0, 4).toString()).toBe("RIFF");
    expect(wav.subarray(8, 12).toString()).toBe("WAVE");
    expect(wav.length).toBe(52);
  });
});

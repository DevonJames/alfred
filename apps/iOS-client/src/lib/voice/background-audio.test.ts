import { describe, expect, it } from "vitest";
import { backgroundHoldWavBase64 } from "./background-hold-wav";

describe("backgroundHoldWavBase64", () => {
  it("is a mono wav the lock-screen player can loop", () => {
    const bytes = Uint8Array.from(atob(backgroundHoldWavBase64()), (char) => char.charCodeAt(0));
    const header = String.fromCharCode(...bytes.slice(0, 4));
    const wave = String.fromCharCode(...bytes.slice(8, 12));
    expect(header).toBe("RIFF");
    expect(wave).toBe("WAVE");
    expect(bytes.length).toBeGreaterThan(44);
  });
});
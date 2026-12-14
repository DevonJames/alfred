import { describe, expect, it } from "vitest";
import { isQuietLiveKitLog } from "./quiet-livekit-logs.js";

describe("isQuietLiveKitLog", () => {
  it("matches the speech start and stop info lines", () => {
    expect(
      isQuietLiveKitLog(
        '{"level":30,"msg":"onInputSpeechStarted"}\n',
      ),
    ).toBe(true);
    expect(
      isQuietLiveKitLog(
        '{"level":30,"userTranscriptionEnabled":false,"msg":"onInputSpeechStopped"}\n',
      ),
    ).toBe(true);
  });

  it("keeps other LiveKit logs", () => {
    expect(isQuietLiveKitLog('{"level":30,"msg":"registered worker"}\n')).toBe(false);
    expect(isQuietLiveKitLog('{"level":50,"msg":"GPT-Live returned an error"}\n')).toBe(false);
  });
});

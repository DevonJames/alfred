import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { addElevenLabsVoice, defaultVoiceChoice, loadVoiceChoice } from "./voice-choice.js";

describe("voice choice", () => {
  let dir: string | undefined;
  const prevData = process.env.ALFRED_DATA_ROOT;
  const prevEleven = process.env.ELEVENLABS_VOICE_ID;

  afterEach(async () => {
    if (prevData === undefined) delete process.env.ALFRED_DATA_ROOT;
    else process.env.ALFRED_DATA_ROOT = prevData;
    if (prevEleven === undefined) delete process.env.ELEVENLABS_VOICE_ID;
    else process.env.ELEVENLABS_VOICE_ID = prevEleven;
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("starts on low-latency with Alfred's ElevenLabs voice", () => {
    delete process.env.ELEVENLABS_VOICE_ID;
    const choice = defaultVoiceChoice();
    expect(choice.stack).toBe("cascade");
    expect(choice.elevenLabsVoices[0]).toEqual({
      id: "qXcNpxDCD6dKvASibF0r",
      name: "Alfred",
    });
    expect(choice.selectedElevenLabsVoiceId).toBe("qXcNpxDCD6dKvASibF0r");
  });

  it("saves an added ElevenLabs voice and selects it", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "alfred-voice-"));
    process.env.ALFRED_DATA_ROOT = dir;
    delete process.env.ELEVENLABS_VOICE_ID;
    await loadVoiceChoice();
    const saved = await addElevenLabsVoice("voice_custom_1", "Night");
    expect(saved.selectedElevenLabsVoiceId).toBe("voice_custom_1");
    expect(saved.elevenLabsVoices.map((voice) => voice.name)).toContain("Night");
    const again = await loadVoiceChoice();
    expect(again.selectedElevenLabsVoiceId).toBe("voice_custom_1");
  });
});

import { describe, expect, it } from "vitest";
import { parseAsideSignoff } from "./aside-signoff.js";
import { formatAsideForSpeech, formatAsideTranscriptBlock } from "./aside-audio.js";

describe("parseAsideSignoff", () => {
  it("reads an end flag from a JSON object", () => {
    expect(parseAsideSignoff('{"end": true}')).toBe(true);
    expect(parseAsideSignoff('Sure.\n{"end": false}')).toBe(false);
  });

  it("does not treat prose as an ending", () => {
    expect(parseAsideSignoff("that's all I need")).toBe(false);
    expect(parseAsideSignoff("")).toBe(false);
  });
});

describe("aside speech", () => {
  it("flattens the dialogue for the speaker", () => {
    expect(formatAsideForSpeech("You: what's next\nAlfred: Dentist at 4.")).toBe(
      "You said: what's next Alfred said: Dentist at 4.",
    );
  });

  it("labels the verbatim block with the meeting timestamp", () => {
    const block = formatAsideTranscriptBlock([
      { offsetSeconds: 125, transcript: "You: thanks\nAlfred: Anytime." },
    ]);
    expect(block).toMatch(/Aside with Alfred at 2:05/);
    expect(block).toMatch(/You: thanks/);
  });
});

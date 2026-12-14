import { describe, expect, it } from "vitest";
import {
  audioMimeFromFilename,
  IMPORTED_PHOTO_OFFSET_SECONDS,
  shouldUseLongImport,
  titleFromFilename,
} from "./note-import-format";

describe("note-import", () => {
  it("maps common recording extensions to audio MIME types", () => {
    expect(audioMimeFromFilename("tour.m4a")).toBe("audio/mp4");
    expect(audioMimeFromFilename("clip.mp3")).toBe("audio/mpeg");
    expect(audioMimeFromFilename("room.wav")).toBe("audio/wav");
    expect(audioMimeFromFilename("voice.aac")).toBe("audio/aac");
    expect(audioMimeFromFilename("tour.m4a", "audio/mp4")).toBe("audio/mp4");
  });

  it("chunks files over the 25 MB STT limit as long imports", () => {
    expect(shouldUseLongImport(24 * 1024 * 1024)).toBe(false);
    expect(shouldUseLongImport(25 * 1024 * 1024 + 1)).toBe(true);
  });

  it("attaches library photos at the start, not a guessed timecode", () => {
    expect(IMPORTED_PHOTO_OFFSET_SECONDS).toBe(0);
  });

  it("turns a filename into a usable title", () => {
    expect(titleFromFilename("Kitchen_walkthrough.m4a")).toBe("Kitchen walkthrough");
  });
});

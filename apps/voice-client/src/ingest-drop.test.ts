import { describe, expect, it } from "vitest";
import { ingestModeForFilename } from "./ingest-drop.js";

describe("ingestModeForFilename", () => {
  it("maps the Memory ingest types", () => {
    expect(ingestModeForFilename("notes.md")).toBe("knowledge");
    expect(ingestModeForFilename("export.json")).toBe("knowledge");
    expect(ingestModeForFilename("scan.PDF")).toBe("document");
    expect(ingestModeForFilename("letter.docx")).toBe("document");
    expect(ingestModeForFilename("receipt.heic")).toBe("photo");
    expect(ingestModeForFilename("node.alfred-memory.zip")).toBe("node-bundle");
  });

  it("rejects files the ingest page does not take", () => {
    expect(ingestModeForFilename("song.mp3")).toBeNull();
    expect(ingestModeForFilename("deck.pptx")).toBeNull();
  });
});

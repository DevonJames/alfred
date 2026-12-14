import { describe, expect, it } from "vitest";
import { toV1Note, v1NotesEnvelope, type V1Note } from "./v1-compat.js";
import type { AudioNoteDto } from "./service.js";

function sample(id: string): AudioNoteDto {
  return {
    id,
    title: `Note ${id}`,
    template: "meeting",
    processingStatus: "completed",
    summary: "summary",
    takeaways: ["a"],
    nextSteps: [{ text: "do it" }],
    openQuestions: [],
    attendees: [{ name: "Ada" }],
    location: null,
    transcript: "hello",
    audioUrl: `/api/notes/${id}/audio`,
    artifactId: null,
    fileEntityId: null,
    episodeId: id,
    durationSeconds: 12,
    createdAt: "2026-11-10T12:00:00.000Z",
    updatedAt: "2026-11-10T12:00:00.000Z",
    photos: [],
    videos: [],
    expectedVideos: 0,
    videoAudioStitched: false,
    expandedSummary: null,
    expandedTakeaways: [],
  };
}

describe("v1 notes envelope", () => {
  it("wraps notes as { data } with voice sourceType", () => {
    const envelope = v1NotesEnvelope([sample("n1"), sample("n2")]);
    expect(envelope.data).toHaveLength(2);
    expect(envelope.data[0]?.sourceType).toBe("voice");
    expect(envelope.data[0]?.id).toBe("n1");
    expect(envelope.data[1]?.title).toBe("Note n2");
  });

  it("honors limit query", () => {
    const envelope = v1NotesEnvelope([sample("a"), sample("b"), sample("c")], "2");
    expect(envelope.data.map((n: V1Note) => n.id)).toEqual(["a", "b"]);
  });

  it("marks a single note as voice", () => {
    expect(toV1Note(sample("x")).sourceType).toBe("voice");
  });
});

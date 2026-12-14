import { describe, expect, it } from "vitest";
import {
  buildExpandPrompt,
  formatPhotoContext,
  parseNoteSummary,
  splitTranscriptForSummary,
} from "./summarization.js";

describe("parseNoteSummary", () => {
  it("extracts alfred-home metadata from a JSON blob", () => {
    const parsed = parseNoteSummary(`
Here you go:
{
  "summary": "Team agreed to ship Friday.",
  "takeaways": ["Ship pricing"],
  "nextSteps": [{"text": "Write the email", "assignee": "Devon", "dueDate": "2026-09-08"}],
  "openQuestions": ["Does marketing need a heads-up?"],
  "attendees": ["Devon"],
  "template": "meeting"
}
`);
    expect(parsed.summary).toBe("Team agreed to ship Friday.");
    expect(parsed.takeaways).toEqual(["Ship pricing"]);
    expect(parsed.nextSteps[0]).toEqual({
      text: "Write the email",
      assignee: "Devon",
      dueDate: "2026-09-08",
    });
    expect(parsed.openQuestions).toHaveLength(1);
    expect(parsed.template).toBe("meeting");
  });

  it("splits a long rental transcript on paragraph boundaries", () => {
    const parts = splitTranscriptForSummary(`${"Alpha. ".repeat(2000)}\n\n${"Beta. ".repeat(2000)}`, 4000);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join(" ").includes("Alpha")).toBe(true);
    expect(parts.join(" ").includes("Beta")).toBe(true);
  });

  it("formats still OCR so summarization can use slide text", () => {
    const context = formatPhotoContext([
      {
        offsetSeconds: 94,
        analysisStatus: "completed",
        analysis: {
          summary: "A pricing slide",
          fullText: "Q3 pricing change ships Friday",
          documentType: "screenshot",
          names: ["Devon"],
        },
      },
    ]);
    expect(context).toContain("1:34");
    expect(context).toContain("Q3 pricing change ships Friday");
    expect(context).toContain("Devon");
  });

  it("asks for a longer companion summary and keeps the brief intact", () => {
    const prompt = buildExpandPrompt({
      text: "We walked the kitchen and measured the pantry.",
      noteType: "meeting",
      participants: ["Devon"],
      briefSummary: "Walked the kitchen.",
      briefTakeaways: ["New appliances"],
    });
    expect(prompt).toContain("Brief summary:\nWalked the kitchen.");
    expect(prompt).toContain("Brief takeaways:\n- New appliances");
    expect(prompt).toContain("Those stay on the note as the default Brief view");
    expect(prompt).toContain("3-6 short paragraphs");
    expect(prompt).toContain("8-15 specific points");
    expect(prompt).toContain("We walked the kitchen and measured the pantry.");
    expect(prompt).not.toContain("2-3 sentences max");
  });
});

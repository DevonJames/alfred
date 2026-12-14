import { describe, expect, it } from "vitest";
import { formatNoteForSpeech, joinSpoken, speakIsoDate } from "./speech.js";

describe("formatNoteForSpeech", () => {
  it("turns a readable analysis into spoken prose without bullets or symbols", () => {
    const speech = formatNoteForSpeech({
      title: "Kitchen walkthrough",
      summary: "Walked the kitchen and measured the pantry",
      takeaways: ["New appliances", "Need to measure the pantry"],
      nextSteps: [{ text: "Write the email", assignee: "Devon", dueDate: "2026-09-08" }],
      openQuestions: ["Does marketing need a heads-up?"],
      attendees: ["Devon", { name: "Sara" }, "Alex"],
      location: "Capitol Hill",
    });
    expect(speech).toContain("Here's your note, Kitchen walkthrough.");
    expect(speech).toContain("This was at Capitol Hill.");
    expect(speech).toContain("People in this note: Devon, Sara, and Alex.");
    expect(speech).toContain("Walked the kitchen and measured the pantry.");
    expect(speech).toContain("The takeaways.");
    expect(speech).toContain("First,");
    expect(speech).toContain("Finally,");
    expect(speech).toContain("Devon should write the email.");
    expect(speech).toContain("Due September 8, 2026.");
    expect(speech).toContain("Open questions.");
    expect(speech).not.toMatch(/[•*$%]/);
    expect(speech).not.toContain("- ");
  });

  it("skips empty sections and still opens cleanly", () => {
    const speech = formatNoteForSpeech({
      title: "Voice memo",
      summary: "Just a reminder to call the office.",
    });
    expect(speech).toBe("Here's your note, Voice memo. Just a reminder to call the office.");
    expect(speech).not.toContain("People in this note");
    expect(speech).not.toContain("Action items");
  });

  it("joins names the way a person would say them", () => {
    expect(joinSpoken(["Devon"])).toBe("Devon");
    expect(joinSpoken(["Devon", "Sara"])).toBe("Devon and Sara");
    expect(joinSpoken(["Devon", "Sara", "Alex"])).toBe("Devon, Sara, and Alex");
  });

  it("speaks ISO dates in full", () => {
    expect(speakIsoDate("2026-09-08")).toBe("September 8, 2026");
  });
});

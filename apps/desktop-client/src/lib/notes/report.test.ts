import { describe, expect, it } from "vitest";
import { formatNoteReport, noteReportFilename } from "./report.js";

describe("formatNoteReport", () => {
  it("includes summary, takeaways, actions, questions, and attendees", () => {
    const { markdown, filename } = formatNoteReport({
      title: "Pricing standup",
      summary: "Team agreed to ship pricing Friday.",
      takeaways: ["Ship Friday", "Tell marketing"],
      nextSteps: [{ text: "Write the email", assignee: "Devon", dueDate: "2026-09-08" }],
      openQuestions: ["Does legal need a look?"],
      attendees: ["Devon", { name: "Sara" }],
      location: "Alexandria",
      createdAt: "2026-09-05T15:30:00.000Z",
    });
    expect(filename).toBe("Pricing standup report.md");
    expect(markdown).toContain("# Pricing standup");
    expect(markdown).toContain("Place: Alexandria");
    expect(markdown).toContain("## Summary");
    expect(markdown).toContain("Team agreed to ship pricing Friday.");
    expect(markdown).toContain("## Key takeaways");
    expect(markdown).toContain("- Ship Friday");
    expect(markdown).toContain("## Action items");
    expect(markdown).toContain("- Write the email (Devon · 2026-09-08)");
    expect(markdown).toContain("## Open questions");
    expect(markdown).toContain("- Does legal need a look?");
    expect(markdown).toContain("## Attendees");
    expect(markdown).toContain("- Devon");
    expect(markdown).toContain("- Sara");
    expect(markdown).not.toContain("Transcript");
  });

  it("uses expanded summary and takeaways when asked", () => {
    const { markdown } = formatNoteReport(
      {
        title: "Tour",
        summary: "Short.",
        takeaways: ["One"],
        expandedSummary: "A longer walkthrough of the kitchen.",
        expandedTakeaways: ["New appliances", "Measure the pantry"],
      },
      { view: "expanded" },
    );
    expect(markdown).toContain("A longer walkthrough of the kitchen.");
    expect(markdown).toContain("- Measure the pantry");
    expect(markdown).not.toContain("\nShort.\n");
  });

  it("writes None for empty sections", () => {
    const { markdown, filename } = formatNoteReport({ title: "Voice memo" });
    expect(filename).toBe("Voice memo report.md");
    expect(markdown).toContain("## Summary\n\nNone");
    expect(markdown).toContain("## Key takeaways\n\nNone");
    expect(markdown).toContain("## Action items\n\nNone");
    expect(markdown).toContain("## Open questions\n\nNone");
    expect(markdown).toContain("## Attendees\n\nNone");
  });
});

describe("noteReportFilename", () => {
  it("strips characters that break downloads", () => {
    expect(noteReportFilename('Q3 / pricing: "draft"')).toBe("Q3 pricing draft report.md");
  });
});

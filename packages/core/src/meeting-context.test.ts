import { describe, expect, it } from "vitest";
import {
  MEETING_CONTEXT_CHARS,
  clipMeetingContext,
  meetingAsideBlock,
  meetingContextBeforeWake,
} from "./meeting-context.js";

describe("clipMeetingContext", () => {
  it("keeps a short transcript whole", () => {
    expect(clipMeetingContext("We ship Friday.")).toBe("We ship Friday.");
  });

  it("keeps the end of a long transcript", () => {
    const head = `OPENING ${"word ".repeat(8_000)}`;
    const tail = "He meant the budget freeze.";
    const clipped = clipMeetingContext(`${head} ${tail}`);
    expect(clipped.endsWith("budget freeze.")).toBe(true);
    expect(clipped.startsWith("…")).toBe(true);
    expect(clipped.includes("OPENING")).toBe(false);
    expect(clipped.length).toBeLessThan(head.length);
  });
});

describe("meetingContextBeforeWake", () => {
  it("removes the question that followed the wake", () => {
    const context = meetingContextBeforeWake(
      "The margin is twelve percent. Hey Alfred, what did he mean by that?",
      "Hey Alfred, what did he mean by that?",
    );
    expect(context).toBe("The margin is twelve percent.");
    expect(context).not.toMatch(/what did he mean/i);
  });
});

describe("meetingAsideBlock", () => {
  it("tells Alfred not to recite the transcript", () => {
    const block = meetingAsideBlock("The margin is twelve percent.");
    expect(block).toMatch(/Do not read the transcript aloud/);
    expect(block).toMatch(/twelve percent/);
  });
});

import { describe, expect, it } from "vitest";
import {
  clipMeetingContext,
  findAlfredWake,
  formatAsideTranscript,
  meetingContextBeforeWake,
} from "./live-notes.js";

describe("findAlfredWake", () => {
  it("catches Hey Alfred and keeps the question", () => {
    const wake = findAlfredWake("We should ship Friday. Hey Alfred, what's next on my agenda?");
    expect(wake?.prompt.toLowerCase()).toContain("what's next");
    expect(wake?.nextIndex).toBeGreaterThan(0);
  });

  it("catches Good morning Alfred", () => {
    const wake = findAlfredWake("Good morning Alfred");
    expect(wake?.prompt.toLowerCase()).toBe("good morning alfred");
  });

  it("catches a bare Alfred at the start of a clause", () => {
    const wake = findAlfredWake("Alfred, what time is the dentist?");
    expect(wake?.prompt.toLowerCase()).toContain("dentist");
  });

  it("does not wake when someone only mentions Alfred", () => {
    expect(findAlfredWake("Then Alfred said the budget was fine.")).toBeNull();
    expect(findAlfredWake("Alfred's calendar is on the wall.")).toBeNull();
  });

  it("does not fire the same wake twice", () => {
    const first = findAlfredWake("Hey Alfred, hello");
    expect(first).not.toBeNull();
    expect(findAlfredWake("Hey Alfred, hello", first!.nextIndex)).toBeNull();
  });
});

describe("meetingContextBeforeWake", () => {
  it("keeps what was said and drops the question", () => {
    expect(
      meetingContextBeforeWake(
        "The margin is twelve percent. Hey Alfred, what did he mean by that?",
        "Hey Alfred, what did he mean by that?",
      ),
    ).toBe("The margin is twelve percent.");
  });

  it("keeps the end when the meeting is long", () => {
    const clipped = clipMeetingContext(`${"OPENING "}${"word ".repeat(8_000)} He meant the freeze.`);
    expect(clipped.endsWith("He meant the freeze.")).toBe(true);
    expect(clipped.startsWith("…")).toBe(true);
    expect(clipped.includes("OPENING")).toBe(false);
  });
});

describe("formatAsideTranscript", () => {
  it("labels both sides", () => {
    expect(
      formatAsideTranscript([
        { role: "you", text: "what's next" },
        { role: "alfred", text: "Dentist at 4." },
      ]),
    ).toBe("You: what's next\nAlfred: Dentist at 4.");
  });
});

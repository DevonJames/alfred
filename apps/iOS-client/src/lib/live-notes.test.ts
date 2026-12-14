import { describe, expect, it } from "vitest";
import {
  findAlfredWake,
  formatAsideTranscript,
  meetingContextBeforeWake,
  clipMeetingContext,
  mergeHeardTranscript,
} from "./live-notes";

describe("findAlfredWake", () => {
  it("catches Hey Alfred and keeps the question", () => {
    const wake = findAlfredWake("We should ship Friday. Hey Alfred, what's next on my agenda?");
    expect(wake?.prompt.toLowerCase()).toContain("what's next");
    expect(wake?.nextIndex).toBeGreaterThan(0);
  });

  it("keeps a time-of-day greeting instead of rewriting it", () => {
    expect(findAlfredWake("Good morning Alfred")?.prompt.toLowerCase()).toBe("good morning alfred");
    expect(findAlfredWake("Hello Alfred")?.prompt.toLowerCase()).toBe("hello alfred");
    expect(findAlfredWake("Alfred")?.prompt).toBe("Hey Alfred");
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

describe("mergeHeardTranscript", () => {
  it("keeps a phrase iOS sends again as a longer final", () => {
    expect(mergeHeardTranscript("Hey", "Hey Alfred")).toBe("Hey Alfred");
    expect(mergeHeardTranscript("Hey Alfred", "Hey Alfred")).toBe("Hey Alfred");
  });

  it("appends a later phrase", () => {
    expect(mergeHeardTranscript("We should ship Friday.", "Hey Alfred")).toBe(
      "We should ship Friday. Hey Alfred",
    );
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

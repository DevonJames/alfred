import { describe, expect, it } from "vitest";
import {
  buildNvcFeedbackMarkdown,
  buildNvcLiveHelpInstructions,
  buildRubricFromToolArgs,
  nvcFeedbackFilename,
  nvcHeardIsHelpEcho,
  parseNvcVoiceCommand,
  slugifyTopic,
} from "./nvc-practice.js";

describe("parseNvcVoiceCommand", () => {
  it("starts me-practice from a clear phrase", () => {
    const intent = parseNvcVoiceCommand("Let's practice NVC, me practice, mild, about the dishes");
    expect(intent?.action).toBe("start");
    if (intent?.action !== "start") return;
    expect(intent.config.mode).toBe("me-practice");
    expect(intent.config.heat).toBe("mild");
    expect(intent.config.topic).toMatch(/dishes/);
  });

  it("parses beginner scaffolding", () => {
    const on = parseNvcVoiceCommand("Start NVC practice beginner mode mild");
    expect(on?.action).toBe("start");
    if (on?.action === "start") expect(on.config.beginner).toBe(true);
    const off = parseNvcVoiceCommand("Let's practice NVC without hints");
    expect(off?.action).toBe("start");
    if (off?.action === "start") expect(off.config.beginner).toBe(false);
  });

  it("starts coach-demo", () => {
    const intent = parseNvcVoiceCommand("Start NVC practice in coach-demo mode hot");
    expect(intent?.action).toBe("start");
    if (intent?.action !== "start") return;
    expect(intent.config.mode).toBe("coach-demo");
    expect(intent.config.heat).toBe("hot");
  });

  it("ends practice", () => {
    expect(parseNvcVoiceCommand("End the practice")?.action).toBe("end");
    expect(parseNvcVoiceCommand("Wrap up NVC and give me feedback")?.action).toBe("end");
  });

  it("ignores unrelated talk", () => {
    expect(parseNvcVoiceCommand("What's the weather?")).toBeNull();
    expect(parseNvcVoiceCommand("Tell me about nonviolent communication")).toBeNull();
  });
});

describe("NVC live help", () => {
  it("asks for one spoken line and then silence", () => {
    const text = buildNvcLiveHelpInstructions("You never listen to me.");
    expect(text).toContain("You never listen to me.");
    expect(text).toContain("Do not rephrase");
    expect(text).toContain("stop speaking");
    expect(text).toContain("No preamble");
  });

  it("treats the spoken help line as echo when the mic hears it back", () => {
    const spoken = "When I hear that I never listen, I feel discouraged, because I need to be heard.";
    expect(nvcHeardIsHelpEcho(spoken, spoken)).toBe(true);
    expect(nvcHeardIsHelpEcho("You never listen to me.", spoken)).toBe(false);
  });
});

describe("nvcFeedbackFilename", () => {
  it("uses date mode and topic slug", () => {
    const name = nvcFeedbackFilename({
      date: new Date("2026-11-14T12:00:00Z"),
      mode: "me-practice",
      topic: "Shared parking spot!",
    });
    expect(name).toBe("NVC-Practice-2026-11-14-me-practice-shared-parking-spot.md");
  });
});

describe("slugifyTopic", () => {
  it("strips punctuation", () => {
    expect(slugifyTopic("Hello, World!!")).toBe("hello-world");
  });
});

describe("buildRubricFromToolArgs", () => {
  it("builds downloadable markdown", () => {
    const rubric = buildRubricFromToolArgs({
      mode: "me-practice",
      heat: "mild",
      topic: "dishes",
      overall: 4,
      summary: "Solid start on needs.",
      observation: 4,
      observationNote: "Mostly concrete.",
      feeling: 3,
      feelingNote: "One thought-feeling slip.",
      need: 4,
      needNote: "Named connection.",
      request: 3,
      requestNote: "A bit vague.",
      empathy: 4,
      empathyNote: "Paraphrased well.",
      jackalAwareness: 3,
      jackalAwarenessNote: "Caught a blame phrase.",
      when: "2026-11-14T12:00:00.000Z",
    });
    expect(rubric.scores).toHaveLength(7);
    const md = buildNvcFeedbackMarkdown(rubric);
    expect(md).toContain("# NVC Practice Feedback");
    expect(md).toContain("Observation vs evaluation");
    expect(rubric.markdown).toContain("NVC Practice Feedback");
  });
});

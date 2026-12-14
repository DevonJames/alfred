import { describe, expect, it } from "vitest";
import { contextBeforeWake, findAlfredWake } from "./live-standby.js";

describe("findAlfredWake", () => {
  it("wakes on Hey Alfred and Good morning Alfred", () => {
    expect(findAlfredWake("Hey Alfred, what's the plan?")?.prompt.toLowerCase()).toContain("what's the plan");
    expect(findAlfredWake("Good morning Alfred")?.prompt.toLowerCase()).toBe("good morning alfred");
  });

  it("does not wake on a mid-sentence mention", () => {
    expect(findAlfredWake("Then Alfred said the budget was fine.")).toBeNull();
    expect(findAlfredWake("Alfred's calendar is on the wall.")).toBeNull();
  });
});

describe("contextBeforeWake", () => {
  it("drops the wake question", () => {
    expect(
      contextBeforeWake(
        "The train is late. Hey Alfred, what did he mean by that?",
        "Hey Alfred, what did he mean by that?",
      ),
    ).toBe("The train is late.");
  });
});

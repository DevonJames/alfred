import { describe, expect, it } from "vitest";
import { IDLE_CAPTION, applyCaption, revealedText, type CaptionState } from "./protocol";

function reveal(state: CaptionState, text: string): CaptionState {
  return applyCaption(state, {
    channel: "alfred.caption",
    type: "reveal",
    text,
    reason: null,
    atMs: null,
  });
}

function start(state: CaptionState, text: string): CaptionState {
  return applyCaption(state, {
    channel: "alfred.caption",
    type: "start",
    text,
    reason: null,
    atMs: null,
  });
}

describe("applyCaption research appends", () => {
  it("grows one reply when the transcript is republished longer", () => {
    let state = start(IDLE_CAPTION, "");
    state = reveal(state, "I'll look that up.");
    state = reveal(state, "I'll look that up. I have that research whenever you want it.");
    expect(revealedText(state)).toBe("I'll look that up. I have that research whenever you want it.");
  });

  it("does not clear the HUD when a mid-reply start is empty", () => {
    let state = reveal(start(IDLE_CAPTION, ""), "I'll look that up.");
    state = start(state, "");
    state = reveal(state, "I'll look that up. I have that research whenever you want it.");
    expect(state.text).toBe("I'll look that up. I have that research whenever you want it.");
    expect(revealedText(state)).toContain("research");
  });

  it("still replaces the line when a genuinely new reply starts", () => {
    const state = start(reveal(IDLE_CAPTION, "Earlier answer."), "A different reply.");
    expect(state.text).toBe("A different reply.");
    expect(state.revealed).toBe(0);
  });
});

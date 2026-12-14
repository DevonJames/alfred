import { describe, expect, it } from "vitest";
import { groupSpeakerTurns } from "./nvc-live-groups.js";

describe("groupSpeakerTurns", () => {
  it("keeps a few close sentences as one person's turn", () => {
    const groups = groupSpeakerTurns([
      { text: "You never listen to me.", atMs: 0 },
      { text: "I keep telling you what I need.", atMs: 1_200 },
      { text: "And then you just change the subject.", atMs: 2_400 },
    ]);
    expect(groups).toEqual([
      "You never listen to me. I keep telling you what I need. And then you just change the subject.",
    ]);
  });

  it("starts a new group after a longer pause", () => {
    const groups = groupSpeakerTurns([
      { text: "You never listen to me.", atMs: 0 },
      { text: "I hear that you want to be listened to.", atMs: 6_000 },
    ]);
    expect(groups).toEqual([
      "You never listen to me.",
      "I hear that you want to be listened to.",
    ]);
  });

  it("still joins a continuation that arrives a little late", () => {
    const groups = groupSpeakerTurns([
      { text: "You never listen to me.", atMs: 0 },
      { text: "because I need to feel heard.", atMs: 5_000 },
    ]);
    expect(groups).toEqual(["You never listen to me. because I need to feel heard."]);
  });

  it("folds a growing draft into the sentence it became", () => {
    const groups = groupSpeakerTurns([
      { text: "You never", atMs: 0 },
      { text: "You never listen to me.", atMs: 400 },
      { text: "I keep telling you.", atMs: 1_600 },
    ]);
    expect(groups).toEqual(["You never listen to me. I keep telling you."]);
  });
});

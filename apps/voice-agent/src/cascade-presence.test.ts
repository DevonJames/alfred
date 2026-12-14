import { describe, expect, it } from "vitest";
import { cascadeRoomHasCaller } from "./cascade-presence.js";

describe("cascadeRoomHasCaller", () => {
  it("stays only while someone other than the agent is in the room", () => {
    expect(cascadeRoomHasCaller([], "alfred-agent")).toBe(false);
    expect(cascadeRoomHasCaller(["alfred-agent"], "alfred-agent")).toBe(false);
    expect(cascadeRoomHasCaller(["alfred-fitness-ab12"], "alfred-agent")).toBe(true);
    expect(cascadeRoomHasCaller(["alfred-agent", "alfred-ios-zz"], "alfred-agent")).toBe(true);
  });
});

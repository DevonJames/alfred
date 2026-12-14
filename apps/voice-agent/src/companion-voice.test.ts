import { describe, expect, it } from "vitest";
import { briefingAllowedForIdentities, isCompanionVoiceIdentity } from "./companion-voice.js";

describe("companion voice", () => {
  it("treats FitnessAlly and Helmsman as companion calls", () => {
    expect(isCompanionVoiceIdentity("alfred-fitness-ab12")).toBe(true);
    expect(isCompanionVoiceIdentity("alfred-finance-cd34")).toBe(true);
    expect(isCompanionVoiceIdentity("alfred-ios-zz")).toBe(false);
    expect(isCompanionVoiceIdentity("alfred-client-web")).toBe(false);
  });

  it("keeps the briefing for Alfred's own clients", () => {
    expect(briefingAllowedForIdentities(["alfred-ios-1"])).toBe(true);
    expect(briefingAllowedForIdentities(["alfred-client-1"])).toBe(true);
    expect(briefingAllowedForIdentities(["alfred-fitness-1"])).toBe(false);
    expect(briefingAllowedForIdentities(["alfred-finance-1"])).toBe(false);
    expect(briefingAllowedForIdentities(["alfred-fitness-1", "alfred-ios-1"])).toBe(true);
  });
});

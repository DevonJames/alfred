import { afterEach, describe, expect, it } from "vitest";
import {
  currentShipExtraSystem,
  demoAsrKeywords,
  demoEngineName,
  demoSecretMatches,
  demoSystemInstructions,
  setDemoSnapshot,
} from "./demo-companion.js";

describe("demo companion", () => {
  afterEach(() => {
    setDemoSnapshot("");
  });

  it("names the speech engine and keywords for MIRA", () => {
    expect(demoEngineName("mira")).toBe("MIRA");
    expect(demoAsrKeywords("mira")).toEqual(["Mira", "MIRA"]);
  });

  it("names the speech engine and keywords for BASH", () => {
    expect(demoEngineName("bash")).toBe("BASH");
    expect(demoAsrKeywords("bash")).toEqual(["Bash", "BASH"]);
  });

  it("keeps Alfred's engine name when demo mode is off", () => {
    expect(demoEngineName(null)).toBe("Alfred live2");
    expect(demoAsrKeywords(null)).toEqual(["Alfred"]);
  });

  it("writes a preamble that does not offer delegate_task", () => {
    const text = demoSystemInstructions("mira");
    expect(text).toContain("You are MIRA, crew aboard this Rock Hopper.");
    expect(text).toContain("CURRENT SHIP");
    expect(text).not.toContain("delegate_task");
  });

  it("compares the demo secret without accepting a missing value", () => {
    expect(demoSecretMatches("rock-secret", "rock-secret")).toBe(true);
    expect(demoSecretMatches("nope", "rock-secret")).toBe(false);
    expect(demoSecretMatches("", "rock-secret")).toBe(false);
    expect(demoSecretMatches("rock-secret", "")).toBe(false);
  });

  it("stores a ship snapshot and clears it when empty", () => {
    setDemoSnapshot("  Fuel is low.  ");
    expect(currentShipExtraSystem()).toBe("CURRENT SHIP\nFuel is low.");
    setDemoSnapshot("   ");
    expect(currentShipExtraSystem()).toBeUndefined();
  });

  it("cuts a snapshot at 4000 characters", () => {
    setDemoSnapshot("x".repeat(4500));
    expect(currentShipExtraSystem()?.length).toBe("CURRENT SHIP\n".length + 4000);
  });
});

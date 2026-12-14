import { describe, expect, it } from "vitest";
import { DEFAULT_SOUL_MD, DEFAULT_USER_MD } from "@alfred/memory";
import {
  normalizeSetupInput,
  upsertHouseholdInstructions,
  upsertUserProfile,
} from "./persona-setup.js";

describe("persona setup", () => {
  it("writes the name into USER.md without dropping later sections", () => {
    const next = upsertUserProfile(DEFAULT_USER_MD, "Maya Chen", "Maya");
    expect(next).toContain("- **Name:** Maya Chen");
    expect(next).toContain("- **What to call them:** Maya");
    expect(next).toContain("## Directives");
    expect(next.match(/## Profile/g)).toHaveLength(1);
  });

  it("appends household instructions to SOUL.md and replaces them on a second pass", () => {
    const once = upsertHouseholdInstructions(DEFAULT_SOUL_MD, "Never mention the office.");
    expect(once).toContain("## Household instructions");
    expect(once).toContain("Never mention the office.");
    expect(once).toContain("## Core Truths");
    const twice = upsertHouseholdInstructions(once, "Call the dog Biscuit.");
    expect(twice).toContain("Call the dog Biscuit.");
    expect(twice).not.toContain("Never mention the office.");
    expect(twice.match(/## Household instructions/g)).toHaveLength(1);
  });

  it("rejects a blank name", () => {
    expect(normalizeSetupInput({ name: "  ", address: "Maya", instructions: "" })).toMatch(/name/i);
  });
});

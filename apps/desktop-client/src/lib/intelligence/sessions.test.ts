import { afterEach, describe, expect, it } from "vitest";
import { attachWorkstation, commandWorkstation, completeCommand, resetIntelligenceSessions, takeCommand } from "./sessions.js";

afterEach(() => {
  resetIntelligenceSessions();
});

describe("workstation session", () => {
  it("delivers a command through the outbound wait", async () => {
    const session = attachWorkstation({
      hostname: "gpu",
      listenUrls: ["http://10.0.0.4:9097"],
      version: "0.2.0",
    });
    const waiting = takeCommand(session.id, 2_000);
    const result = commandWorkstation(session.id, "GET", "/v1/health", {});
    const command = await waiting;
    expect(command?.path).toBe("/v1/health");
    expect(completeCommand(session.id, command!.id, { status: 200, body: { ok: true } })).toBe(true);
    await expect(result).resolves.toEqual({ status: 200, body: { ok: true } });
  });

  it("returns an empty command when nothing is queued", async () => {
    const session = attachWorkstation({ hostname: "gpu", listenUrls: [], version: "0.2.0" });
    await expect(takeCommand(session.id, 20)).resolves.toBeNull();
  });
});

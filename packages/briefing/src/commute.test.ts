import { describe, expect, it, vi } from "vitest";
import {
  commuteDirection,
  fetchCommute,
  formatCommuteSpeech,
  normalizeSwitchTime,
} from "./commute.js";

describe("commute direction", () => {
  const zone = "America/New_York";

  it("is the drive to work before the switch time", () => {
    const morning = new Date("2026-12-13T13:30:00.000Z");
    expect(commuteDirection(morning, zone, "15:00")).toBe("to-work");
  });

  it("is the drive home at the switch time and after", () => {
    const atSwitch = new Date("2026-12-13T20:00:00.000Z");
    const evening = new Date("2026-12-13T22:15:00.000Z");
    expect(commuteDirection(atSwitch, zone, "15:00")).toBe("from-work");
    expect(commuteDirection(evening, zone, "15:00")).toBe("from-work");
  });

  it("rejects a bad clock and keeps 15:00", () => {
    expect(normalizeSwitchTime("25:99")).toBe("15:00");
    expect(normalizeSwitchTime("9:05")).toBe("09:05");
  });
});

describe("commute speech", () => {
  it("mentions traffic when the delay is at least two minutes", () => {
    expect(
      formatCommuteSpeech({
        direction: "to-work",
        travelMinutes: 28,
        delayMinutes: 6,
        distanceMiles: 12,
      }),
    ).toBe("The drive to work is about 28 minutes. Traffic is adding about 6 minutes.");
  });

  it("names the drive home without a small delay", () => {
    expect(
      formatCommuteSpeech({
        direction: "from-work",
        travelMinutes: 34,
        delayMinutes: 1,
        distanceMiles: 12,
      }),
    ).toBe("The drive home is about 34 minutes.");
  });
});

describe("fetchCommute", () => {
  it("geocodes both addresses and reads the live route", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/geocode/")) {
        const home = url.includes("Home%20Street") || url.includes("Home Street");
        return new Response(
          JSON.stringify({
            results: [{ position: home ? { lat: 40.1, lon: -74.1 } : { lat: 40.7, lon: -74 } }],
          }),
          { status: 200 },
        );
      }
      expect(url).toContain("40.1,-74.1:40.7,-74");
      expect(url).toContain("traffic=true");
      return new Response(
        JSON.stringify({
          routes: [
            {
              summary: {
                lengthInMeters: 19312,
                travelTimeInSeconds: 1680,
                trafficDelayInSeconds: 360,
              },
            },
          ],
        }),
        { status: 200 },
      );
    });
    const commute = await fetchCommute({
      homeAddress: "Home Street",
      workAddress: "Work Plaza",
      direction: "to-work",
      apiKey: "test-key",
      fetchImpl: fetchImpl as typeof fetch,
    });
    expect(commute).toEqual({
      direction: "to-work",
      travelMinutes: 28,
      delayMinutes: 6,
      distanceMiles: 12,
    });
  });

  it("returns nothing when the key is missing", async () => {
    const previous = process.env.TOMTOM_API_KEY;
    delete process.env.TOMTOM_API_KEY;
    await expect(
      fetchCommute({
        homeAddress: "Home",
        workAddress: "Work",
        direction: "to-work",
        apiKey: "",
      }),
    ).resolves.toBeNull();
    if (previous) process.env.TOMTOM_API_KEY = previous;
  });
});

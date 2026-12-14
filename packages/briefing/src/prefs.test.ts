import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  loadBriefingPrefs,
  resolveIncludeLaunches,
  saveBriefingPrefs,
} from "./prefs.js";

describe("resolveIncludeLaunches", () => {
  it("respects on/off/request", () => {
    expect(resolveIncludeLaunches("on", {})).toBe(true);
    expect(resolveIncludeLaunches("off", { userText: "brief me with launches" })).toBe(false);
    expect(resolveIncludeLaunches("request", { userText: "brief me" })).toBe(false);
    expect(resolveIncludeLaunches("request", { userText: "brief me with launches" })).toBe(true);
    expect(resolveIncludeLaunches("request", { requestFlag: true })).toBe(true);
  });
});

describe("briefing prefs file", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    delete process.env.BRIEFING_PREFS_PATH;
    for (const d of dirs) await rm(d, { recursive: true, force: true });
  });

  it("round-trips prefs JSON", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "alfred-prefs-"));
    dirs.push(dir);
    process.env.BRIEFING_PREFS_PATH = path.join(dir, "prefs.json");
    await saveBriefingPrefs({
      launchesMode: "on",
      launchLocationIds: "11,27",
      includeCrypto: false,
      cryptoId: "ethereum",
      includeMetals: true,
      metalSymbol: "silver",
      includeIngestedNotes: false,
      includeMedicineMorning: true,
      includeMedicineMidday: true,
      includeMedicineEvening: true,
      includeFitness: false,
      includeFinance: false,
      newsSources: ["NPR", "BBC News"],
      agendaCalendarIds: ["work-cal"],
      includeCommute: true,
      homeAddress: "1 Home Street",
      workAddress: "2 Work Plaza",
      commuteSwitchTime: "16:30",
    });
    const loaded = await loadBriefingPrefs();
    expect(loaded.launchesMode).toBe("on");
    expect(loaded.launchLocationIds).toBe("11,27");
    expect(loaded.includeCrypto).toBe(false);
    expect(loaded.cryptoId).toBe("ethereum");
    expect(loaded.includeMetals).toBe(true);
    expect(loaded.metalSymbol).toBe("silver");
    expect(loaded.includeIngestedNotes).toBe(false);
    expect(loaded.includeMedicineMorning).toBe(true);
    expect(loaded.includeMedicineMidday).toBe(false);
    expect(loaded.includeMedicineEvening).toBe(false);
    expect(loaded.includeFitness).toBe(false);
    expect(loaded.includeFinance).toBe(false);
    expect(loaded.newsSources).toEqual(["NPR", "BBC News"]);
    expect(loaded.agendaCalendarIds).toEqual(["work-cal"]);
    expect(loaded.includeCommute).toBe(true);
    expect(loaded.homeAddress).toBe("1 Home Street");
    expect(loaded.workAddress).toBe("2 Work Plaza");
    expect(loaded.commuteSwitchTime).toBe("16:30");
  });

  it("defaults fitness and finance includes on when omitted", async () => {
    const { writeFile, mkdir } = await import("node:fs/promises");
    const dir = await mkdtemp(path.join(tmpdir(), "alfred-prefs-"));
    dirs.push(dir);
    const file = path.join(dir, "prefs.json");
    process.env.BRIEFING_PREFS_PATH = file;
    await mkdir(dir, { recursive: true });
    await writeFile(
      file,
      JSON.stringify({
        launchesMode: "request",
        launchLocationIds: "11",
        includeCrypto: true,
        cryptoId: "bitcoin",
        includeMetals: false,
        metalSymbol: "gold",
        includeIngestedNotes: true,
        includeMedicineMorning: false,
        newsSources: ["AP News"],
        agendaCalendarIds: [],
      }),
      "utf8",
    );
    const loaded = await loadBriefingPrefs();
    expect(loaded.includeFitness).toBe(true);
    expect(loaded.includeFinance).toBe(true);
  });
});

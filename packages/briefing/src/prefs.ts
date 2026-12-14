import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { defaultBriefingDataDir } from "@alfred/memory";
import type { BriefingConfig, LaunchesMode } from "./config.js";
import { normalizeSwitchTime } from "./commute.js";
import { loadBriefingConfig } from "./config.js";
import { wantsLaunches } from "./intent.js";

export type { LaunchesMode };

/** User-editable Daily Brief preferences (persisted JSON). */
export interface BriefingPrefs {
  launchesMode: LaunchesMode;
  /** Comma-separated Launch Library location IDs. */
  launchLocationIds: string;
  includeCrypto: boolean;
  cryptoId: string;
  includeMetals: boolean;
  metalSymbol: "gold" | "silver";
  /** Include Notes ingest digest (saved X / YouTube links) in the briefing. */
  includeIngestedNotes: boolean;
  /** Speak untaken morning medicine in the daily briefing. */
  includeMedicineMorning: boolean;
  /**
   * Reserved for a future mid-day briefing. Always stored false.
   * The daily briefing does not read this flag.
   */
  includeMedicineMidday: boolean;
  /** Reserved for a future evening briefing. Always stored false. */
  includeMedicineEvening: boolean;
  /** Include FitnessAlly training + meals when a current plan is on disk. */
  includeFitness: boolean;
  /** Include Helmsman bills/cards/debts/payoff when a current plan is on disk. */
  includeFinance: boolean;
  newsSources: string[];
  /** EventKit calendar ids whose events on today's date are read into the briefing. */
  agendaCalendarIds: string[];
  /** Include the TomTom drive time. Off until home and work are set. */
  includeCommute: boolean;
  homeAddress: string;
  workAddress: string;
  /** Local HH:MM when the brief switches from the drive to work to the drive home. */
  commuteSwitchTime: string;
}

export const CRYPTO_OPTIONS: Array<{ id: string; label: string }> = [
  { id: "bitcoin", label: "Bitcoin" },
  { id: "ethereum", label: "Ethereum" },
  { id: "solana", label: "Solana" },
  { id: "cardano", label: "Cardano" },
  { id: "ripple", label: "XRP" },
  { id: "dogecoin", label: "Dogecoin" },
];

/** Curated SpaceDevs location IDs for the preferences UI. */
export const LAUNCH_SITE_OPTIONS: Array<{ id: string; label: string }> = [
  { id: "11", label: "Vandenberg SFB, CA" },
  { id: "27", label: "Cape Canaveral / CCSFS, FL" },
  { id: "14", label: "Wallops Flight Facility, VA" },
  { id: "18", label: "Starbase (Boca Chica), TX" },
  { id: "15", label: "Kennedy Space Center, FL" },
];

export function defaultBriefingPrefs(): BriefingPrefs {
  return {
    launchesMode: "request",
    launchLocationIds: "11",
    includeCrypto: true,
    cryptoId: "bitcoin",
    includeMetals: false,
    metalSymbol: "gold",
    includeIngestedNotes: true,
    includeMedicineMorning: false,
    includeMedicineMidday: false,
    includeMedicineEvening: false,
    includeFitness: true,
    includeFinance: true,
    newsSources: ["AP News", "BBC News", "TechCrunch"],
    agendaCalendarIds: [],
    includeCommute: false,
    homeAddress: "",
    workAddress: "",
    commuteSwitchTime: "15:00",
  };
}

export function prefsPath(profileId?: string): string {
  const id = profileId ?? process.env.ALFRED_PROFILE_ID ?? "profile.default";
  const override = process.env.BRIEFING_PREFS_PATH?.trim();
  if (override) return path.resolve(override);
  return path.join(defaultBriefingDataDir(id), "prefs.json");
}

function normalizePrefs(raw: Partial<BriefingPrefs> | null | undefined): BriefingPrefs {
  const d = defaultBriefingPrefs();
  if (!raw || typeof raw !== "object") return d;

  const mode = raw.launchesMode;
  const launchesMode: LaunchesMode =
    mode === "on" || mode === "off" || mode === "request" ? mode : d.launchesMode;

  const metalSymbol =
    raw.metalSymbol === "silver" || raw.metalSymbol === "gold"
      ? raw.metalSymbol
      : d.metalSymbol;

  const newsSources = Array.isArray(raw.newsSources)
    ? raw.newsSources.map(String).map((s) => s.trim()).filter(Boolean).slice(0, 10)
    : d.newsSources;

  const agendaCalendarIds = Array.isArray(raw.agendaCalendarIds)
    ? [...new Set(raw.agendaCalendarIds.map(String).map((id) => id.trim()).filter(Boolean))].slice(0, 40)
    : d.agendaCalendarIds;

  const launchLocationIds =
    typeof raw.launchLocationIds === "string" && raw.launchLocationIds.trim()
      ? raw.launchLocationIds
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
          .join(",")
      : d.launchLocationIds;

  const cryptoId =
    typeof raw.cryptoId === "string" && raw.cryptoId.trim()
      ? raw.cryptoId.trim().toLowerCase()
      : d.cryptoId;

  return {
    launchesMode,
    launchLocationIds: launchLocationIds || d.launchLocationIds,
    includeCrypto: raw.includeCrypto !== undefined ? Boolean(raw.includeCrypto) : d.includeCrypto,
    cryptoId,
    includeMetals: raw.includeMetals !== undefined ? Boolean(raw.includeMetals) : d.includeMetals,
    metalSymbol,
    includeIngestedNotes:
      raw.includeIngestedNotes !== undefined
        ? Boolean(raw.includeIngestedNotes)
        : d.includeIngestedNotes,
    includeMedicineMorning:
      raw.includeMedicineMorning !== undefined
        ? Boolean(raw.includeMedicineMorning)
        : d.includeMedicineMorning,
    // Mid-day and evening briefings do not exist yet, so these stay off.
    includeMedicineMidday: false,
    includeMedicineEvening: false,
    includeFitness:
      raw.includeFitness !== undefined ? Boolean(raw.includeFitness) : d.includeFitness,
    includeFinance:
      raw.includeFinance !== undefined ? Boolean(raw.includeFinance) : d.includeFinance,
    newsSources: newsSources.length ? newsSources : d.newsSources,
    agendaCalendarIds,
    includeCommute:
      raw.includeCommute !== undefined ? Boolean(raw.includeCommute) : d.includeCommute,
    homeAddress: typeof raw.homeAddress === "string" ? raw.homeAddress.trim() : d.homeAddress,
    workAddress: typeof raw.workAddress === "string" ? raw.workAddress.trim() : d.workAddress,
    commuteSwitchTime: normalizeSwitchTime(raw.commuteSwitchTime, d.commuteSwitchTime),
  };
}

export async function loadBriefingPrefs(profileId?: string): Promise<BriefingPrefs> {
  try {
    const raw = await readFile(prefsPath(profileId), "utf8");
    return normalizePrefs(JSON.parse(raw) as Partial<BriefingPrefs>);
  } catch {
    return defaultBriefingPrefs();
  }
}

export async function saveBriefingPrefs(
  prefs: BriefingPrefs,
  profileId?: string,
): Promise<BriefingPrefs> {
  const normalized = normalizePrefs(prefs);
  const file = prefsPath(profileId);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
  return normalized;
}

/** Env defaults + saved prefs (prefs win for UI-managed fields). */
export async function resolveBriefingConfig(
  overrides: Partial<BriefingConfig> = {},
): Promise<BriefingConfig> {
  const profileId =
    overrides.profileId ?? process.env.ALFRED_PROFILE_ID ?? "profile.default";
  const prefs = await loadBriefingPrefs(profileId);
  return loadBriefingConfig({
    profileId,
    launchesMode: prefs.launchesMode,
    launchLocationIds: prefs.launchLocationIds,
    includeCrypto: prefs.includeCrypto,
    cryptoId: prefs.cryptoId,
    includeMetals: prefs.includeMetals,
    metalSymbol: prefs.metalSymbol,
    includeIngestedNotes: prefs.includeIngestedNotes,
    includeMedicineMorning: prefs.includeMedicineMorning,
    includeFitness: prefs.includeFitness,
    includeFinance: prefs.includeFinance,
    newsSources: prefs.newsSources,
    agendaCalendarIds: prefs.agendaCalendarIds,
    includeCommute: prefs.includeCommute,
    homeAddress: prefs.homeAddress,
    workAddress: prefs.workAddress,
    commuteSwitchTime: prefs.commuteSwitchTime,
    ...overrides,
  });
}

/**
 * - on: always
 * - off: never
 * - request: when user text asks for launches, or HTTP ?launches=1
 */
export function resolveIncludeLaunches(
  mode: LaunchesMode,
  opts: { userText?: string; requestFlag?: boolean } = {},
): boolean {
  if (mode === "on") return true;
  if (mode === "off") return false;
  if (opts.requestFlag === true) return true;
  if (opts.userText) return wantsLaunches(opts.userText);
  return false;
}

import { readFinanceDayPlan, readFitnessDayPlan } from "@alfred/briefing";
import { listDevices } from "./device-store.js";

/** What a paired companion app can contribute to the daily brief. */
export interface BriefingIntegrationSource {
  id: "fitness" | "finance";
  label: string;
  /** Short labels for the Settings → Briefing page. */
  provides: string[];
  /** Paired device and/or a pushed day-plan on disk. */
  connected: boolean;
}

function isFitnessDevice(deviceType: string | null | undefined): boolean {
  const key = (deviceType ?? "").trim().toLowerCase();
  return key === "fitnessally" || key.startsWith("fitnessally-");
}

function isFinanceDevice(deviceType: string | null | undefined): boolean {
  const key = (deviceType ?? "").trim().toLowerCase();
  return (
    key === "finance" ||
    key === "helmsman" ||
    key.startsWith("finance-") ||
    key.startsWith("helmsman-") ||
    key === "alfred-finance"
  );
}

/**
 * Catalog entries for Settings → Briefing. Sections hide until the matching
 * app has paired or pushed a day plan.
 */
export async function listBriefingIntegrationSources(): Promise<BriefingIntegrationSource[]> {
  const [devices, fitnessPlan, financePlan] = await Promise.all([
    listDevices().catch(() => []),
    readFitnessDayPlan().catch(() => null),
    readFinanceDayPlan().catch(() => null),
  ]);
  const fitnessPaired = devices.some((device) => isFitnessDevice(device.deviceType));
  const financePaired = devices.some((device) => isFinanceDevice(device.deviceType));
  return [
    {
      id: "fitness",
      label: "FitnessAlly",
      provides: ["Training", "Meals"],
      connected: fitnessPaired || Boolean(fitnessPlan),
    },
    {
      id: "finance",
      label: "Helmsman",
      provides: ["Bills this week", "Cards", "Debts", "Payoff plan"],
      connected: financePaired || Boolean(financePlan),
    },
  ];
}

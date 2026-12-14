import { getBriefingDayKey, localDateTimeParts } from "./day.js";

export type FitnessItemStatus = "scheduled" | "in_progress" | "completed" | "skipped";
export type FitnessMealType = "breakfast" | "lunch" | "dinner" | "snack";

export interface FitnessMeal {
  id: string;
  name: string;
  mealType: FitnessMealType;
  servings?: number;
  status: FitnessItemStatus;
  notes?: string;
}

export interface FitnessWorkout {
  id: string;
  name: string;
  status: FitnessItemStatus;
  notes?: string;
}

export type FitnessMedicinePeriod = "morning" | "midday" | "evening";
export type FitnessPracticePeriod = FitnessMedicinePeriod;

export interface FitnessPractice {
  id: string;
  name: string;
  period: FitnessPracticePeriod;
  /** How long the practice takes. Used to decide whether it still fits in this part of the day. */
  durationMinutes: number;
  status: FitnessItemStatus;
  /** Set by FitnessAlly on the one practice that is next as of `asOf`. Speech still checks that it fits now. */
  next?: boolean;
}

export interface FitnessMedicine {
  id: string;
  name: string;
  period: FitnessMedicinePeriod;
  quantity?: string;
  instruction?: string;
  status: FitnessItemStatus;
}

/** Snapshot FitnessAlly pushes. Alfred does not keep the recipe, exercise, or medicine catalog. */
export interface FitnessDayPlan {
  date: string;
  timezone: string;
  asOf: string;
  meals: FitnessMeal[];
  workouts: FitnessWorkout[];
  /** Omitted by older snapshots. */
  medicine?: FitnessMedicine[];
  /** Today's embodiment practices. Omitted by older snapshots. */
  practices?: FitnessPractice[];
}

const MEAL_ORDER: FitnessMealType[] = ["breakfast", "lunch", "dinner", "snack"];
const MEDICINE_ORDER: FitnessMedicinePeriod[] = ["morning", "midday", "evening"];
/** Local minute-of-day when that practice's window closes. Evening stays open. */
const PRACTICE_END_MINUTE: Record<FitnessPracticePeriod, number | null> = {
  morning: 11 * 60,
  midday: 14 * 60,
  evening: null,
};
const STATUSES: FitnessItemStatus[] = ["scheduled", "in_progress", "completed", "skipped"];
const PLAN_TTL_MS = 36 * 60 * 60 * 1000;

export function fitnessPlanIsCurrent(
  plan: FitnessDayPlan,
  now: Date,
  timezone: string,
  dayStart = "04:30",
): boolean {
  const asOf = Date.parse(plan.asOf);
  if (!Number.isFinite(asOf)) return false;
  const age = now.getTime() - asOf;
  if (age > PLAN_TTL_MS || age < -5 * 60 * 1000) return false;
  return plan.date === getBriefingDayKey(now, timezone, dayStart);
}

export function formatFitnessSpeech(
  plan: FitnessDayPlan,
  now = new Date(),
  timezone = "America/Los_Angeles",
): string | null {
  const parts: string[] = [];
  const workouts = plan.workouts.filter(isUpcoming).map((item) => item.name);
  if (workouts.length) {
    parts.push(`On your training plan today: ${joinSpoken(workouts)}.`);
  }
  const meals = [...plan.meals].filter(isUpcoming).sort(byMealType);
  if (meals.length) {
    const spoken = meals.map((meal) => `${meal.mealType} is ${meal.name}`);
    parts.push(`Meals today: ${joinSpoken(spoken)}.`);
  }
  for (const period of MEDICINE_ORDER) {
    const due = (plan.medicine ?? []).filter((item) => item.period === period && isUpcoming(item));
    if (!due.length) continue;
    const label = period === "midday" ? "Mid-day" : period.charAt(0).toUpperCase() + period.slice(1);
    parts.push(`${label} medicine: ${joinSpoken(due.map(speakMedicine))}.`);
  }
  const next = spokenEmbodimentPractice(plan.practices ?? [], now, timezone);
  if (next) {
    parts.push(`Next embodiment practice: ${next.name}, about ${next.durationMinutes} minutes.`);
  }
  return parts.length ? parts.join(" ") : null;
}

export function formatFitnessMarkdown(plan: FitnessDayPlan): string {
  const sections: string[] = [];
  if (plan.workouts.length) {
    sections.push(
      "## Training",
      "",
      ...plan.workouts.map((item) => `- ${item.name}${statusSuffix(item.status)}`),
    );
  }
  if (plan.meals.length) {
    if (sections.length) sections.push("");
    sections.push(
      "## Meals",
      "",
      ...[...plan.meals].sort(byMealType).map((meal) => {
        const title = meal.mealType.charAt(0).toUpperCase() + meal.mealType.slice(1);
        return `- ${title}: ${meal.name}${statusSuffix(meal.status)}`;
      }),
    );
  }
  const medicine = [...(plan.medicine ?? [])].sort(byMedicinePeriod);
  if (medicine.length) {
    if (sections.length) sections.push("");
    sections.push(
      "## Medicine",
      "",
      ...medicine.map((item) => `- ${periodLabel(item.period)}: ${speakMedicine(item)}${statusSuffix(item.status)}`),
    );
  }
  const practices = plan.practices ?? [];
  if (practices.length) {
    if (sections.length) sections.push("");
    sections.push(
      "## Embodiment",
      "",
      ...practices.map(
        (item) => `- ${periodLabel(item.period)}: ${item.name}, ${item.durationMinutes} min${statusSuffix(item.status)}`,
      ),
    );
  }
  return sections.join("\n");
}

export function fitnessDisplayLines(
  plan: FitnessDayPlan,
  now = new Date(),
  timezone = plan.timezone,
): {
  training: string[];
  meals: string[];
  medicine: string[];
  practices: string[];
} {
  return {
    training: plan.workouts.map((item) => `${item.name}${statusSuffix(item.status)}`),
    meals: [...plan.meals]
      .sort(byMealType)
      .map((meal) => {
        const title = meal.mealType.charAt(0).toUpperCase() + meal.mealType.slice(1);
        return `${title}: ${meal.name}${statusSuffix(meal.status)}`;
      }),
    medicine: [...(plan.medicine ?? [])].sort(byMedicinePeriod).map((item) => {
      return `${periodLabel(item.period)}: ${speakMedicine(item)}${statusSuffix(item.status)}`;
    }),
    practices: (plan.practices ?? []).map((item) => {
      const next = spokenEmbodimentPractice(plan.practices ?? [], now, timezone);
      const marker = next && item.id === next.id ? " — next" : "";
      return `${periodLabel(item.period)}: ${item.name}, ${item.durationMinutes} min${statusSuffix(item.status)}${marker}`;
    }),
  };
}

export function spokenEmbodimentPractice(
  practices: FitnessPractice[],
  now: Date,
  timezone: string,
): FitnessPractice | null {
  const nowMinute = localMinuteOfDay(now, timezone);
  const marked = practices.find((item) => item.next && isUpcoming(item) && practiceFits(item, nowMinute));
  return marked ?? nextEmbodimentPractice(practices, now, timezone);
}

/**
 * The next practice that is still due and still fits before its part of the day ends.
 * A practice that would run past the window is skipped in favor of the following one.
 */
export function nextEmbodimentPractice(
  practices: FitnessPractice[],
  now: Date,
  timezone: string,
): FitnessPractice | null {
  const upcoming = MEDICINE_ORDER.flatMap((period) =>
    practices.filter((item) => item.period === period && isUpcoming(item)),
  );
  if (!upcoming.length) return null;
  const nowMinute = localMinuteOfDay(now, timezone);
  const fitting = upcoming.find((practice) => practiceFits(practice, nowMinute));
  return fitting ?? upcoming.find((practice) => practiceStillOpen(practice, nowMinute)) ?? null;
}

/** Spoken answer for the whole FitnessAlly day, or one workout, meal, or the pills still due. */
export function speakFitnessPlan(plan: FitnessDayPlan | null, now: Date, timezone: string, dayStart?: string): string {
  const current = currentFitnessPlan(plan, now, timezone, dayStart);
  if (typeof current === "string") return current;
  return formatFitnessSpeech(current, now, timezone) ?? "Nothing is still scheduled in today's FitnessAlly plan.";
}

export function speakFitnessWorkout(plan: FitnessDayPlan | null, now: Date, timezone: string, dayStart?: string): string {
  const current = currentFitnessPlan(plan, now, timezone, dayStart);
  if (typeof current === "string") return current;
  const upcoming = current.workouts.filter(isUpcoming);
  if (upcoming.length) return `Today's workout is ${joinSpoken(upcoming.map((item) => item.name))}.`;
  const done = current.workouts.filter((item) => item.status === "completed");
  if (done.length) return `You've already done today's workout: ${joinSpoken(done.map((item) => item.name))}.`;
  return "There isn't a workout on today's plan.";
}

export function speakFitnessMeal(
  plan: FitnessDayPlan | null,
  mealType: FitnessMealType,
  now: Date,
  timezone: string,
  dayStart?: string,
): string {
  const current = currentFitnessPlan(plan, now, timezone, dayStart);
  if (typeof current === "string") return current;
  const label = mealType.charAt(0).toUpperCase() + mealType.slice(1);
  const meals = current.meals.filter((meal) => meal.mealType === mealType);
  if (!meals.length) return `${label} isn't on today's plan.`;
  const upcoming = meals.filter(isUpcoming);
  const names = joinSpoken((upcoming.length ? upcoming : meals).map((meal) => meal.name));
  if (upcoming.length) return `${label} is ${names}.`;
  return `You've already had ${mealType}: ${names}.`;
}

export function speakFitnessMedicine(plan: FitnessDayPlan | null, now: Date, timezone: string, dayStart?: string): string {
  const current = currentFitnessPlan(plan, now, timezone, dayStart);
  if (typeof current === "string") return current;
  const items = current.medicine ?? [];
  if (!items.length) return "Today's plan doesn't list any pills.";
  const parts: string[] = [];
  for (const period of MEDICINE_ORDER) {
    const due = items.filter((item) => item.period === period && isUpcoming(item));
    if (!due.length) continue;
    const label = period === "midday" ? "Mid-day" : period.charAt(0).toUpperCase() + period.slice(1);
    parts.push(`${label}: ${joinSpoken(due.map(speakMedicine))}.`);
  }
  if (parts.length) return `Pills still to take. ${parts.join(" ")}`;
  return "You've already taken today's pills.";
}

function currentFitnessPlan(
  plan: FitnessDayPlan | null,
  now: Date,
  timezone: string,
  dayStart?: string,
): FitnessDayPlan | string {
  if (!plan || !fitnessPlanIsCurrent(plan, now, timezone, dayStart)) {
    return "I don't have today's FitnessAlly plan.";
  }
  return plan;
}

export function isFitnessItemStatus(value: string): value is FitnessItemStatus {
  return (STATUSES as string[]).includes(value);
}

export function isFitnessMealType(value: string): value is FitnessMealType {
  return (MEAL_ORDER as string[]).includes(value);
}

function isUpcoming(item: { status: FitnessItemStatus }): boolean {
  return item.status === "scheduled" || item.status === "in_progress";
}

function byMealType(a: FitnessMeal, b: FitnessMeal): number {
  return MEAL_ORDER.indexOf(a.mealType) - MEAL_ORDER.indexOf(b.mealType);
}

function byMedicinePeriod(a: FitnessMedicine, b: FitnessMedicine): number {
  return MEDICINE_ORDER.indexOf(a.period) - MEDICINE_ORDER.indexOf(b.period);
}

function periodLabel(period: FitnessMedicinePeriod): string {
  if (period === "midday") return "Mid-day";
  return period.charAt(0).toUpperCase() + period.slice(1);
}

function localMinuteOfDay(now: Date, timezone: string): number {
  const parts = localDateTimeParts(now, timezone);
  return parts.hour * 60 + parts.minute;
}

function practiceStillOpen(practice: FitnessPractice, nowMinute: number): boolean {
  const end = PRACTICE_END_MINUTE[practice.period];
  return end == null || nowMinute < end;
}

function practiceFits(practice: FitnessPractice, nowMinute: number): boolean {
  const end = PRACTICE_END_MINUTE[practice.period];
  if (end == null) return true;
  if (nowMinute >= end) return false;
  const duration = Math.max(1, Math.round(practice.durationMinutes) || 1);
  return nowMinute + duration <= end;
}

function speakMedicine(item: FitnessMedicine): string {
  const quantity = item.quantity?.trim();
  return quantity ? `${item.name}, ${quantity}` : item.name;
}

export function isFitnessMedicinePeriod(value: string): value is FitnessMedicinePeriod {
  return (MEDICINE_ORDER as string[]).includes(value);
}

function statusSuffix(status: FitnessItemStatus): string {
  if (status === "scheduled") return "";
  if (status === "in_progress") return " — in progress";
  if (status === "completed") return " — done";
  return " — skipped";
}

function joinSpoken(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

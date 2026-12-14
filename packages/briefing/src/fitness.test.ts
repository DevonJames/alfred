import { describe, expect, it } from "vitest";
import { fitnessDisplayLines, formatFitnessSpeech, speakFitnessMeal, speakFitnessMedicine, speakFitnessPlan, speakFitnessWorkout, type FitnessDayPlan } from "./fitness.js";

const plan: FitnessDayPlan = {
  date: "2026-10-14",
  timezone: "America/New_York",
  asOf: "2026-10-14T15:00:00.000Z",
  meals: [
    { id: "b", name: "Greek yogurt", mealType: "breakfast", status: "scheduled" },
    { id: "l", name: "chicken rice bowl", mealType: "lunch", status: "scheduled" },
    { id: "d", name: "salmon", mealType: "dinner", status: "completed" },
  ],
  workouts: [
    { id: "w", name: "Push day", status: "scheduled" },
    { id: "r", name: "30 minute run", status: "in_progress" },
  ],
};

describe("formatFitnessSpeech", () => {
  it("speaks upcoming meals and workouts after the agenda style", () => {
    expect(formatFitnessSpeech(plan)).toBe(
      "On your training plan today: Push day, and 30 minute run. Meals today: breakfast is Greek yogurt, and lunch is chicken rice bowl.",
    );
  });

  it("speaks untaken medicine by time of day and keeps taken items on the written list", () => {
    const withMedicine: FitnessDayPlan = {
      ...plan,
      medicine: [
        {
          id: "d",
          name: "Vitamin D",
          period: "morning",
          quantity: "1 capsule",
          instruction: "with breakfast",
          status: "scheduled",
        },
        { id: "m", name: "Magnesium", period: "morning", quantity: "1 scoop", status: "completed" },
        { id: "e", name: "Fish oil", period: "evening", quantity: "1 softgel", status: "scheduled" },
      ],
    };
    const speech = formatFitnessSpeech(withMedicine) ?? "";
    expect(speech).toContain("Morning medicine: Vitamin D, 1 capsule.");
    expect(speech).toContain("Evening medicine: Fish oil, 1 softgel.");
    expect(speech).not.toContain("Magnesium");
    expect(fitnessDisplayLines(withMedicine).medicine.join("\n")).toContain("Magnesium");
  });

  it("names the next practice that still fits in this part of the day", () => {
    const withPractices: FitnessDayPlan = {
      ...plan,
      practices: [
        { id: "morning", name: "Grounding and Intention", period: "morning", durationMinutes: 20, status: "scheduled" },
        { id: "midday", name: "Quick Reset", period: "midday", durationMinutes: 5, status: "scheduled" },
        { id: "evening", name: "Complete Embodiment Practice", period: "evening", durationMinutes: 30, status: "scheduled" },
      ],
    };
    const morning = formatFitnessSpeech(withPractices, new Date("2026-10-14T12:00:00.000Z"), "America/New_York");
    expect(morning).toContain("Next embodiment practice: Grounding and Intention, about 20 minutes.");
    const speech = formatFitnessSpeech(withPractices, new Date("2026-10-14T14:50:00.000Z"), "America/New_York");
    expect(speech).toContain("Next embodiment practice: Quick Reset, about 5 minutes.");
    const lines = fitnessDisplayLines(withPractices, new Date("2026-10-14T14:50:00.000Z"), "America/New_York").practices.join("\n");
    expect(lines).toContain("Grounding and Intention");
    expect(lines).toContain("Quick Reset");
    expect(lines).toContain("Complete Embodiment Practice");
    expect(lines).toContain("Quick Reset, 5 min — next");
  });

  it("does not speak a practice that is already done", () => {
    const withPractices: FitnessDayPlan = {
      ...plan,
      practices: [
        { id: "morning", name: "Grounding and Intention", period: "morning", durationMinutes: 20, status: "completed" },
        { id: "midday", name: "Quick Reset", period: "midday", durationMinutes: 5, status: "scheduled", next: true },
        { id: "evening", name: "Complete Embodiment Practice", period: "evening", durationMinutes: 30, status: "scheduled" },
      ],
    };
    const speech = formatFitnessSpeech(withPractices, new Date("2026-10-14T13:00:00.000Z"), "America/New_York") ?? "";
    expect(speech).toContain("Next embodiment practice: Quick Reset, about 5 minutes.");
    expect(speech).not.toContain("Grounding and Intention");
    expect(fitnessDisplayLines(withPractices, new Date("2026-10-14T13:00:00.000Z"), "America/New_York").practices.join("\n")).toContain(
      "Grounding and Intention",
    );
  });

  it("answers a workout, one meal, and the pills still due", () => {
    const now = new Date("2026-10-14T16:00:00.000Z");
    const zone = "America/New_York";
    const withPills: FitnessDayPlan = {
      ...plan,
      medicine: [
        { id: "d", name: "Vitamin D", period: "morning", quantity: "1 capsule", status: "scheduled" },
        { id: "m", name: "Magnesium", period: "evening", quantity: "1 scoop", status: "completed" },
      ],
    };
    expect(speakFitnessWorkout(withPills, now, zone)).toBe(
      "Today's workout is Push day, and 30 minute run.",
    );
    expect(speakFitnessMeal(withPills, "lunch", now, zone)).toBe(
      "Lunch is chicken rice bowl.",
    );
    expect(speakFitnessMedicine(withPills, now, zone)).toBe(
      "Pills still to take. Morning: Vitamin D, 1 capsule.",
    );
  });

  it("omits a stale or wrong-day snapshot", () => {
    expect(speakFitnessPlan(plan, new Date("2026-10-16T15:00:00.000Z"), "America/New_York")).toBe(
      "I don't have today's FitnessAlly plan.",
    );
    expect(speakFitnessPlan(plan, new Date("2026-10-14T16:00:00.000Z"), "America/New_York")).toMatch(
      /Greek yogurt/,
    );
  });
});

import { describe, expect, it } from "vitest";
import { formatFinanceSpeech, speakFinancePlan, type FinanceDayPlan } from "./finance.js";

const plan: FinanceDayPlan = {
  date: "2026-10-14",
  timezone: "America/New_York",
  asOf: "2026-10-14T15:00:00.000Z",
  bills: [{ name: "Rent", dueOn: "2026-10-15", amount: 1200 }],
  cards: [{ name: "Sample Card", balance: 400, minimum: 35, dueDay: 31, autopay: true, apr: 24.99 }],
  debts: [{ name: "Student loan", payoff: 8000, payment: 150 }],
  payoff: { monthlyPayment: 250, months: 18, interest: 400, focus: "Sample Card", targetMonth: "2028-04" },
};

describe("formatFinanceSpeech", () => {
  it("speaks bills, minimums, and the highest-APR focus without symbols", () => {
    const speech = formatFinanceSpeech(plan);
    expect(speech).toMatch(/Rent is 1 thousand 200 dollars, due Thursday/);
    expect(speech).toMatch(/Sample Card minimum is 35 dollars, due on the 31st, on autopay/);
    expect(speech).toMatch(/Student loan payoff is 8 thousand dollars/);
    expect(speech).toMatch(/Extra payment goes to Sample Card, the highest APR/);
    expect(speech).not.toMatch(/\$|%/);
  });

  it("omits a stale or wrong-day snapshot", () => {
    expect(speakFinancePlan(plan, new Date("2026-10-16T15:00:00.000Z"), "America/New_York")).toBe(
      "I don't have today's Helmsman plan.",
    );
    expect(speakFinancePlan(plan, new Date("2026-10-14T16:00:00.000Z"), "America/New_York")).toMatch(/Rent/);
  });
});

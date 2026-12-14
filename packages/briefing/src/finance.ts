import { getBriefingDayKey } from "./day.js";
import { speakUsdAmount } from "./speech.js";

/** One bill Helmsman expects within the week. Amounts are dollars. */
export interface FinanceBill {
  name: string;
  dueOn: string;
  amount: number;
  account?: string;
}

/** A credit card with a balance. APR is a percent, such as 24.99. */
export interface FinanceCard {
  name: string;
  balance: number;
  minimum?: number;
  dueDay?: number;
  autopay?: boolean;
  apr?: number;
  statementBalance?: number;
}

/** A debt or financed asset that is not one of the cards above. */
export interface FinanceDebt {
  name: string;
  payoff: number;
  payment?: number;
  paymentsLeft?: number;
  apr?: number;
}

/** The payoff plan Helmsman already computed. Highest APR is the focus name. */
export interface FinancePayoff {
  monthlyPayment: number;
  months?: number;
  interest?: number;
  focus?: string;
  targetMonth?: string;
}

/** Snapshot Helmsman pushes. Alfred does not open the Helmsman database. */
export interface FinanceDayPlan {
  date: string;
  timezone: string;
  asOf: string;
  bills: FinanceBill[];
  cards: FinanceCard[];
  debts: FinanceDebt[];
  payoff?: FinancePayoff;
}

const PLAN_TTL_MS = 36 * 60 * 60 * 1000;
const FOCUS_KINDS = ["transaction", "account", "debt", "budget", "payoff"] as const;
export type FinanceFocusKind = (typeof FOCUS_KINDS)[number];

export function financePlanIsCurrent(
  plan: FinanceDayPlan,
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

export function formatFinanceSpeech(plan: FinanceDayPlan): string | null {
  const parts: string[] = [];
  if (plan.bills.length) {
    const spoken = plan.bills.map((bill) => {
      const when = speakWeekday(bill.dueOn, plan.timezone);
      const amount = speakUsdAmount(bill.amount);
      return when ? `${bill.name} is ${amount}, due ${when}` : `${bill.name} is ${amount}`;
    });
    parts.push(`Bills this week: ${joinSpoken(spoken)}.`);
  }
  if (plan.cards.length) {
    const spoken = plan.cards.map((card) => {
      if (card.minimum != null && card.dueDay) {
        const autopay = card.autopay ? ", on autopay" : "";
        return `${card.name} minimum is ${speakUsdAmount(card.minimum)}, due on the ${ordinal(card.dueDay)}${autopay}`;
      }
      return `${card.name} balance is ${speakUsdAmount(card.balance)}`;
    });
    parts.push(`Cards: ${joinSpoken(spoken)}.`);
  }
  if (plan.debts.length) {
    const spoken = plan.debts.map((debt) => {
      const payment = debt.payment != null ? `, payment ${speakUsdAmount(debt.payment)}` : "";
      return `${debt.name} payoff is ${speakUsdAmount(debt.payoff)}${payment}`;
    });
    parts.push(`Other debts: ${joinSpoken(spoken)}.`);
  }
  if (plan.payoff) {
    const focus = plan.payoff.focus?.trim();
    const payment = speakUsdAmount(plan.payoff.monthlyPayment);
    const where = focus ? ` Extra payment goes to ${focus}, the highest APR.` : " Extra payment goes to the highest APR.";
    parts.push(`The payoff plan is ${payment} a month.${where}`);
  }
  return parts.length ? parts.join(" ") : null;
}

export function formatFinanceMarkdown(plan: FinanceDayPlan): string {
  const sections: string[] = [];
  if (plan.bills.length) {
    sections.push("## Bills", "", ...plan.bills.map((bill) => `- ${bill.name}: ${money(bill.amount)} due ${bill.dueOn}`));
  }
  if (plan.cards.length) {
    if (sections.length) sections.push("");
    sections.push(
      "## Cards",
      "",
      ...plan.cards.map((card) => {
        const minimum = card.minimum != null ? `, minimum ${money(card.minimum)}` : "";
        const due = card.dueDay ? ` on the ${ordinal(card.dueDay)}` : "";
        return `- ${card.name}: ${money(card.balance)}${minimum}${due}`;
      }),
    );
  }
  if (plan.debts.length) {
    if (sections.length) sections.push("");
    sections.push("## Debts", "", ...plan.debts.map((debt) => `- ${debt.name}: ${money(debt.payoff)}`));
  }
  if (plan.payoff) {
    if (sections.length) sections.push("");
    const focus = plan.payoff.focus ? ` Focus: ${plan.payoff.focus}.` : "";
    sections.push("## Payoff", "", `- ${money(plan.payoff.monthlyPayment)} a month.${focus}`);
  }
  return sections.join("\n");
}

export function financeDisplayLines(plan: FinanceDayPlan): string[] {
  const lines: string[] = [];
  for (const bill of plan.bills) lines.push(`${bill.name} due ${bill.dueOn}`);
  for (const card of plan.cards) {
    const due = card.dueDay ? ` due on the ${ordinal(card.dueDay)}` : "";
    lines.push(`${card.name}${due}`);
  }
  for (const debt of plan.debts) lines.push(debt.name);
  if (plan.payoff?.focus) lines.push(`Extra payment to ${plan.payoff.focus}`);
  return lines;
}

/** Spoken answer for bills, minimums, and how to pay the balances down. */
export function speakFinancePlan(plan: FinanceDayPlan | null, now: Date, timezone: string, dayStart?: string): string {
  if (!plan || !financePlanIsCurrent(plan, now, timezone, dayStart)) {
    return "I don't have today's Helmsman plan.";
  }
  return formatFinanceSpeech(plan) ?? "Nothing is due in today's Helmsman plan.";
}

/** Tool result: the spoken brief plus the figures, so another payoff order can be discussed. */
export function formatFinancePlanPrompt(plan: FinanceDayPlan | null, now: Date, timezone: string, dayStart?: string): string {
  if (!plan || !financePlanIsCurrent(plan, now, timezone, dayStart)) {
    return "I don't have today's Helmsman plan.";
  }
  const speech = formatFinanceSpeech(plan) ?? "Nothing is due in today's Helmsman plan.";
  return [
    speech,
    "Pay minimums, then extra dollars to the highest APR. Discuss another order from these figures. Do not write a new plan back into the books. Do not invent a balance.",
    JSON.stringify(plan),
  ].join("\n");
}

export function isFinanceFocusKind(value: string): value is FinanceFocusKind {
  return (FOCUS_KINDS as readonly string[]).includes(value);
}

function speakWeekday(isoDate: string, timezone: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return "";
  const date = new Date(`${isoDate}T12:00:00`);
  if (!Number.isFinite(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: timezone }).format(date);
  } catch {
    return "";
  }
}

function ordinal(day: number): string {
  const teen = day % 100;
  if (teen >= 11 && teen <= 13) return `${day}th`;
  if (day % 10 === 1) return `${day}st`;
  if (day % 10 === 2) return `${day}nd`;
  if (day % 10 === 3) return `${day}rd`;
  return `${day}th`;
}

function money(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  return `$${rounded.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function joinSpoken(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

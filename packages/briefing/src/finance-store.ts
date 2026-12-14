import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { resolveRepoRoot } from "@alfred/memory";
import {
  financePlanIsCurrent,
  isFinanceFocusKind,
  type FinanceBill,
  type FinanceCard,
  type FinanceDayPlan,
  type FinanceDebt,
  type FinancePayoff,
} from "./finance.js";

const FOCUS_TTL_MS = 15 * 60 * 1000;
const FOCUS_MAX_CHARS = 12_000;
const MAX_BILLS = 8;
const MAX_CARDS = 6;
const MAX_DEBTS = 6;

export class FinanceStoreError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface FinanceFocusRecord {
  deviceId: string;
  updatedAt: string;
  card: Record<string, unknown>;
}

interface FocusFile {
  devices: FinanceFocusRecord[];
}

export function financeDir(dir?: string): string {
  if (dir?.trim()) return path.resolve(dir);
  const fromEnv = process.env.ALFRED_FINANCE_DIR?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  return path.join(resolveRepoRoot(), "data", "desktop-client");
}

function planPath(dir?: string): string {
  return path.join(financeDir(dir), "finance-plan.json");
}

function focusPath(dir?: string): string {
  return path.join(financeDir(dir), "finance-focus.json");
}

export async function readFinanceDayPlan(dir?: string): Promise<FinanceDayPlan | null> {
  try {
    const raw = await readFile(planPath(dir), "utf8");
    const parsed = JSON.parse(raw) as FinanceDayPlan;
    return parsed?.date ? parsed : null;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    throw err;
  }
}

export async function loadCurrentFinanceDayPlan(
  now: Date,
  timezone: string,
  dayStart?: string,
  dir?: string,
): Promise<FinanceDayPlan | null> {
  const plan = await readFinanceDayPlan(dir);
  if (!plan || !financePlanIsCurrent(plan, now, timezone, dayStart)) return null;
  return plan;
}

/** Later `asOf` wins. An older snapshot is refused so a delayed client cannot overwrite a newer plan. */
export async function saveFinanceDayPlan(body: unknown, dir?: string): Promise<FinanceDayPlan> {
  const plan = parseFinanceDayPlan(body);
  const existing = await readFinanceDayPlan(dir);
  if (existing && Date.parse(plan.asOf) < Date.parse(existing.asOf)) {
    throw new FinanceStoreError(409, "stale");
  }
  await writeJson(planPath(dir), plan);
  return plan;
}

export async function clearFinanceDayPlan(dir?: string): Promise<void> {
  await writeJson(planPath(dir), null);
}

export function parseFinanceDayPlan(body: unknown): FinanceDayPlan {
  if (!body || typeof body !== "object") throw new FinanceStoreError(400, "A day plan object is required");
  const raw = body as Record<string, unknown>;
  const date = typeof raw.date === "string" ? raw.date.trim() : "";
  const timezone = typeof raw.timezone === "string" ? raw.timezone.trim() : "";
  const asOf = typeof raw.asOf === "string" ? raw.asOf.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new FinanceStoreError(400, "date must be YYYY-MM-DD");
  if (!timezone || timezone.length > 80) throw new FinanceStoreError(400, "timezone is required");
  if (!Number.isFinite(Date.parse(asOf))) throw new FinanceStoreError(400, "asOf must be an ISO time");
  if (!Array.isArray(raw.bills) || !Array.isArray(raw.cards) || !Array.isArray(raw.debts)) {
    throw new FinanceStoreError(400, "bills, cards, and debts must be arrays");
  }
  if (raw.bills.length > MAX_BILLS) throw new FinanceStoreError(400, `At most ${MAX_BILLS} bills`);
  if (raw.cards.length > MAX_CARDS) throw new FinanceStoreError(400, `At most ${MAX_CARDS} cards`);
  if (raw.debts.length > MAX_DEBTS) throw new FinanceStoreError(400, `At most ${MAX_DEBTS} debts`);
  const plan: FinanceDayPlan = {
    date,
    timezone,
    asOf: new Date(asOf).toISOString(),
    bills: raw.bills.map(parseBill),
    cards: raw.cards.map(parseCard),
    debts: raw.debts.map(parseDebt),
  };
  if (raw.payoff != null) plan.payoff = parsePayoff(raw.payoff);
  return plan;
}

export async function saveFinanceFocus(deviceId: string, body: unknown, dir?: string): Promise<FinanceFocusRecord> {
  const card = parseFinanceFocusCard(body);
  const file = await readFocusFile(dir);
  const next: FinanceFocusRecord = { deviceId, updatedAt: new Date().toISOString(), card };
  const devices = file.devices.filter((item) => item.deviceId !== deviceId);
  devices.push(next);
  await writeJson(focusPath(dir), { devices });
  return next;
}

export async function clearFinanceFocus(deviceId: string, dir?: string): Promise<void> {
  const file = await readFocusFile(dir);
  await writeJson(focusPath(dir), { devices: file.devices.filter((item) => item.deviceId !== deviceId) });
}

export async function readFinanceFocus(deviceId: string, now = new Date(), dir?: string): Promise<FinanceFocusRecord | null> {
  const file = await readFocusFile(dir);
  const found = file.devices.find((item) => item.deviceId === deviceId);
  if (!found || focusExpired(found, now)) return null;
  return found;
}

export async function readNewestFinanceFocus(now = new Date(), dir?: string): Promise<FinanceFocusRecord | null> {
  const file = await readFocusFile(dir);
  const live = file.devices.filter((item) => !focusExpired(item, now));
  live.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return live[0] ?? null;
}

export function formatFinanceFocusPrompt(card: Record<string, unknown>): string {
  return [
    "The user has a Helmsman charge, account, debt, budget, or payoff on screen. \"This charge\", \"this card\", and \"this one\" mean this card.",
    "Answer from the card. If a detail is not in the card, say so. Do not store the card as a memory. Do not ask which charge when a card is present.",
    "When they ask to look the charge up on the web, call delegate_task with category browser. Put the merchant, amount, and date from this card in the task text. Do not invent a merchant.",
    "For bills, minimums, and how to pay balances down, use get_finance_plan. Pay minimums, then extra dollars to the highest APR. Do not write a new plan back.",
    JSON.stringify(card),
  ].join("\n");
}

export function parseFinanceFocusCard(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new FinanceStoreError(400, "A focus card object is required");
  }
  const card = body as Record<string, unknown>;
  const kind = typeof card.kind === "string" ? card.kind : "";
  if (!isFinanceFocusKind(kind)) {
    throw new FinanceStoreError(400, "kind must be transaction, account, debt, budget, or payoff");
  }
  if (typeof card.name !== "string" || !card.name.trim()) {
    throw new FinanceStoreError(400, "name is required");
  }
  const encoded = JSON.stringify(card);
  if (encoded.length > FOCUS_MAX_CHARS) {
    throw new FinanceStoreError(400, "Focus card is too large");
  }
  return JSON.parse(encoded) as Record<string, unknown>;
}

async function readFocusFile(dir?: string): Promise<FocusFile> {
  try {
    const raw = await readFile(focusPath(dir), "utf8");
    const parsed = JSON.parse(raw) as Partial<FocusFile>;
    return { devices: Array.isArray(parsed.devices) ? parsed.devices : [] };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { devices: [] };
    throw err;
  }
}

function focusExpired(record: FinanceFocusRecord, now: Date): boolean {
  const at = Date.parse(record.updatedAt);
  return !Number.isFinite(at) || now.getTime() - at > FOCUS_TTL_MS;
}

function parseBill(value: unknown): FinanceBill {
  if (!value || typeof value !== "object") throw new FinanceStoreError(400, "Each bill must be an object");
  const raw = value as Record<string, unknown>;
  const dueOn = typeof raw.dueOn === "string" ? raw.dueOn.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueOn)) throw new FinanceStoreError(400, "bill dueOn must be YYYY-MM-DD");
  const bill: FinanceBill = { name: cleanName(raw.name), dueOn, amount: dollars(raw.amount, "bill amount") };
  const account = cleanOptional(raw.account);
  if (account) bill.account = account;
  return bill;
}

function parseCard(value: unknown): FinanceCard {
  if (!value || typeof value !== "object") throw new FinanceStoreError(400, "Each card must be an object");
  const raw = value as Record<string, unknown>;
  const card: FinanceCard = { name: cleanName(raw.name), balance: dollars(raw.balance, "card balance") };
  const minimum = optionalDollars(raw.minimum);
  if (minimum != null) card.minimum = minimum;
  if (typeof raw.dueDay === "number" && raw.dueDay >= 1 && raw.dueDay <= 31) card.dueDay = Math.trunc(raw.dueDay);
  if (typeof raw.autopay === "boolean") card.autopay = raw.autopay;
  const apr = optionalPercent(raw.apr);
  if (apr != null) card.apr = apr;
  const statementBalance = optionalDollars(raw.statementBalance);
  if (statementBalance != null) card.statementBalance = statementBalance;
  return card;
}

function parseDebt(value: unknown): FinanceDebt {
  if (!value || typeof value !== "object") throw new FinanceStoreError(400, "Each debt must be an object");
  const raw = value as Record<string, unknown>;
  const debt: FinanceDebt = { name: cleanName(raw.name), payoff: dollars(raw.payoff, "debt payoff") };
  const payment = optionalDollars(raw.payment);
  if (payment != null) debt.payment = payment;
  if (typeof raw.paymentsLeft === "number" && Number.isFinite(raw.paymentsLeft) && raw.paymentsLeft >= 0) {
    debt.paymentsLeft = Math.round(raw.paymentsLeft);
  }
  const apr = optionalPercent(raw.apr);
  if (apr != null) debt.apr = apr;
  return debt;
}

function parsePayoff(value: unknown): FinancePayoff {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new FinanceStoreError(400, "payoff must be an object");
  }
  const raw = value as Record<string, unknown>;
  const payoff: FinancePayoff = { monthlyPayment: dollars(raw.monthlyPayment, "payoff payment") };
  if (typeof raw.months === "number" && Number.isFinite(raw.months) && raw.months >= 0) payoff.months = Math.round(raw.months);
  const interest = optionalDollars(raw.interest);
  if (interest != null) payoff.interest = interest;
  const focus = cleanOptional(raw.focus);
  if (focus) payoff.focus = focus;
  const targetMonth = typeof raw.targetMonth === "string" ? raw.targetMonth.trim() : "";
  if (/^\d{4}-\d{2}$/.test(targetMonth)) payoff.targetMonth = targetMonth;
  return payoff;
}

function cleanName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > 200) throw new FinanceStoreError(400, "name is required");
  return name;
}

function cleanOptional(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text) return undefined;
  return text.slice(0, 200);
}

function dollars(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new FinanceStoreError(400, `${label} must be a dollar amount`);
  }
  return Math.round(value * 100) / 100;
}

function optionalDollars(value: unknown): number | undefined {
  if (value == null || value === "") return undefined;
  return dollars(value, "amount");
}

function optionalPercent(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) return undefined;
  return Math.round(value * 100) / 100;
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

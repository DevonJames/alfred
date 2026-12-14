import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  FinanceStoreError,
  readFinanceDayPlan,
  readFinanceFocus,
  saveFinanceDayPlan,
  saveFinanceFocus,
} from "./finance-store.js";

const plan = {
  date: "2026-10-14",
  timezone: "America/New_York",
  asOf: "2026-10-14T15:00:00.000Z",
  bills: [{ name: "Rent", dueOn: "2026-10-15", amount: 1200 }],
  cards: [],
  debts: [],
  payoff: { monthlyPayment: 200, focus: "Sample Card" },
};

describe("finance day plan store", () => {
  let dir: string;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("keeps the later snapshot and refuses an older one", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "alfred-finance-"));
    await saveFinanceDayPlan(plan, dir);
    await saveFinanceDayPlan({ ...plan, asOf: "2026-10-14T16:00:00.000Z", bills: [] }, dir);
    const stored = await readFinanceDayPlan(dir);
    expect(stored?.bills).toEqual([]);
    await expect(saveFinanceDayPlan({ ...plan, asOf: "2026-10-14T15:30:00.000Z" }, dir)).rejects.toMatchObject({
      status: 409,
    });
    await expect(saveFinanceDayPlan({ ...plan, asOf: "2026-10-14T15:30:00.000Z" }, dir)).rejects.toBeInstanceOf(
      FinanceStoreError,
    );
  });

  it("stores a transaction card for one device and drops it when it expires", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "alfred-finance-"));
    await saveFinanceFocus("device-1", { kind: "transaction", name: "Market", amount: -12.4, postedOn: "2026-10-14" }, dir);
    const live = await readFinanceFocus("device-1", new Date(), dir);
    expect(live?.card.name).toBe("Market");
    const later = new Date(Date.now() + 16 * 60 * 1000);
    expect(await readFinanceFocus("device-1", later, dir)).toBeNull();
  });
});

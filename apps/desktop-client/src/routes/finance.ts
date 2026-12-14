/**
 * Helmsman bridge. Device bearer required.
 *
 * PUT/GET/DELETE /api/finance/day-plan
 * PUT/DELETE /api/finance/focus
 */

import {
  clearFinanceDayPlan,
  clearFinanceFocus,
  createBriefingController,
  FinanceStoreError,
  formatFinanceFocusPrompt,
  readFinanceDayPlan,
  readFinanceFocus,
  saveFinanceDayPlan,
  saveFinanceFocus,
} from "@alfred/briefing";
import { Hono } from "hono";
import { requireDevice, type DeviceVariables } from "../middleware/require-device.js";

export const financeRouter = new Hono<{ Variables: DeviceVariables }>();

financeRouter.use("*", requireDevice);

financeRouter.get("/day-plan", async (c) => {
  const plan = await readFinanceDayPlan();
  return c.json({ plan });
});

financeRouter.put("/day-plan", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }
  try {
    const plan = await saveFinanceDayPlan(body);
    await invalidateBriefing();
    return c.json({ plan });
  } catch (err) {
    return financeError(c, err);
  }
});

financeRouter.delete("/day-plan", async (c) => {
  await clearFinanceDayPlan();
  await invalidateBriefing();
  return c.json({ ok: true });
});

financeRouter.put("/focus", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }
  try {
    const saved = await saveFinanceFocus(c.get("device").id, body);
    return c.json({ ok: true, updatedAt: saved.updatedAt, prompt: formatFinanceFocusPrompt(saved.card) });
  } catch (err) {
    return financeError(c, err);
  }
});

financeRouter.delete("/focus", async (c) => {
  await clearFinanceFocus(c.get("device").id);
  return c.json({ ok: true });
});

financeRouter.get("/focus", async (c) => {
  const focus = await readFinanceFocus(c.get("device").id);
  if (!focus) return c.json({ card: null });
  return c.json({ card: focus.card, updatedAt: focus.updatedAt });
});

function financeError(c: { json: (body: unknown, status?: number) => Response }, err: unknown): Response {
  if (err instanceof FinanceStoreError) {
    return c.json({ error: err.message }, err.status);
  }
  return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
}

async function invalidateBriefing(): Promise<void> {
  try {
    await createBriefingController({}).invalidateTodayCache();
  } catch (err) {
    console.warn("[finance] briefing cache", err instanceof Error ? err.message : err);
  }
}

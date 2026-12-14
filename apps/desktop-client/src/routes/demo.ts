import { Hono } from "hono";
import {
  demoCompanion,
  demoDisplayName,
  demoSecretMatches,
  setDemoSnapshot,
} from "../lib/demo-companion.js";
import { speechEngineReady } from "../lib/speech-engine.js";

export const demoRouter = new Hono();

function unauthorized(header: string | undefined): boolean {
  return !demoSecretMatches(header);
}

demoRouter.get("/health", (c) => {
  const companion = demoCompanion();
  if (!companion) return c.json({ error: "Not found" }, 404);
  if (unauthorized(c.req.header("x-demo-secret"))) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  return c.json({
    companion: demoDisplayName(companion),
    speechEngineReady: speechEngineReady(),
    profileId: process.env.ALFRED_PROFILE_ID?.trim() || "profile.default",
  });
});

demoRouter.post("/situation", async (c) => {
  if (!demoCompanion()) return c.json({ error: "Not found" }, 404);
  if (unauthorized(c.req.header("x-demo-secret"))) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  let body: { snapshot?: unknown };
  try {
    body = (await c.req.json()) as { snapshot?: unknown };
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  if (typeof body.snapshot !== "string") {
    return c.json({ error: "snapshot is required" }, 400);
  }
  setDemoSnapshot(body.snapshot);
  return c.json({ ok: true });
});

/**
 * Phone NVC Live Help. Text model writes the reply; the phone plays the audio.
 * Not the GPT-Live session.
 */
import { Hono } from "hono";
import { nvcLiveHelp } from "../lib/nvc-live-help.js";
import { requireDevice } from "../middleware/require-device.js";

export const nvcLiveRouter = new Hono();

nvcLiveRouter.use("*", requireDevice);

nvcLiveRouter.post("/live-help", async (c) => {
  let body: { text?: unknown };
  try {
    body = (await c.req.json()) as { text?: unknown };
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text) return c.json({ error: "text is required" }, 400);
  try {
    const result = await nvcLiveHelp(text);
    return c.json(result);
  } catch (err) {
    console.error("[nvc-live] help failed:", err);
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
});

import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import {
  exchangeFriendCode,
  loadFriendCode,
  resolveFriendBroker,
  saveFriendBroker,
} from "../lib/friend-session.js";
import { startManagedVoice, voiceRunning } from "../lib/managed-voice.js";
import {
  applyPersonaSetup,
  loadSetupRecord,
  setupRequired,
  type PersonaSetupInput,
} from "../lib/persona-setup.js";

export const setupRouter = new Hono();

const uiDir = resolve(dirname(fileURLToPath(import.meta.url)), "../ui");

setupRouter.get("/", async (c) => {
  const html = await readFile(resolve(uiDir, "setup.html"), "utf8");
  return c.html(html);
});

setupRouter.get("/status", async (c) => {
  const record = await loadSetupRecord();
  const code = await loadFriendCode();
  const broker = await resolveFriendBroker();
  return c.json({
    required: setupRequired(),
    complete: !setupRequired() || record != null,
    broker: setupRequired() || Boolean(broker),
    brokerUrl: broker,
    hasFriendCode: Boolean(code),
    name: record?.name ?? "",
    address: record?.address ?? "",
    instructions: record?.instructions ?? "",
    voice: voiceRunning() ? "running" : "stopped",
  });
});

setupRouter.post("/", async (c) => {
  let body: Partial<PersonaSetupInput> & { friendCode?: string; brokerUrl?: string } = {};
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return c.json({ error: "That form was not readable." }, 400);
  }
  try {
    const record = await applyPersonaSetup({
      name: body.name ?? "",
      address: body.address ?? "",
      instructions: body.instructions ?? "",
    });
    if (setupRequired() || (body.brokerUrl ?? "").trim()) {
      if ((body.brokerUrl ?? "").trim()) await saveFriendBroker(body.brokerUrl ?? "");
      const code = (body.friendCode ?? "").trim() || (await loadFriendCode()) || "";
      if (!code) return c.json({ error: "Enter the friend code the owner sent you." }, 400);
      if (!(await resolveFriendBroker())) {
        return c.json({ error: "Enter the broker address the owner sent you." }, 400);
      }
      await exchangeFriendCode(code);
      startManagedVoice();
    }
    return c.json({ ok: true, name: record.name, address: record.address });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Setup failed.";
    return c.json({ error: message }, 400);
  }
});

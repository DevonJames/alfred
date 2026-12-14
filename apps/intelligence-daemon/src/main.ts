/**
 * Workstation agent for Intelligence Box.
 *
 * Listens on the LAN for Alfred when a direct URL is configured, and also
 * dials out to Alfred (LAN, then the alfrd.net relay) so the model machine
 * does not need an open inbound port.
 */
import { mkdir } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { discoverAlfred } from "./connect.js";
import { ensureOmlx } from "./omlx.js";
import { machineHostname, machineListenUrls } from "./runtime.js";
import { configFromEnv, createDaemonServer, dispatch, type DaemonConfig } from "./server.js";

const VERSION = "0.2.0";

function log(message: string): void {
  console.log(`[intelligence] ${message}`);
}

async function attachLoop(config: DaemonConfig): Promise<void> {
  const token = process.env.ALFRED_WORKSTATION_TOKEN?.trim() || config.token;
  const serverId = process.env.ALFRED_SERVER_ID?.trim();
  const claimSecret = process.env.ALFRED_CLAIM_SECRET?.trim();
  const directUrl = process.env.ALFRED_DIRECT_URL?.trim();
  if (!token || (!directUrl && !(serverId && claimSecret))) {
    log("Outbound attach is off. Set ALFRED_DIRECT_URL, or ALFRED_SERVER_ID and ALFRED_CLAIM_SECRET.");
    return;
  }
  let delay = 1000;
  while (true) {
    try {
      const found = await discoverAlfred({
        directUrl,
        serverId,
        claimSecret,
        cloudUrl: process.env.ALFRD_CLOUD_URL,
      });
      if (!found) throw new Error("Alfred did not answer on LAN or the relay");
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (found.cloudToken && found.baseUrl.includes("/proxy/")) {
        headers["x-cloud-token"] = `Bearer ${found.cloudToken}`;
      }
      const attach = await fetch(`${found.baseUrl}/intelligence/api/attach`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          token,
          hostname: machineHostname(),
          listenUrls: machineListenUrls(config.listenPort),
          version: VERSION,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!attach.ok) throw new Error(`Attach failed (${attach.status})`);
      const session = (await attach.json()) as { sessionId?: string };
      if (!session.sessionId) throw new Error("Alfred did not return a session");
      log(`Attached to Alfred via ${found.via} (${found.baseUrl})`);
      delay = 1000;
      await poll(config, found.baseUrl, headers, token, session.sessionId);
    } catch (err) {
      log(err instanceof Error ? err.message : String(err));
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, 30_000);
    }
  }
}

async function poll(config: DaemonConfig, baseUrl: string, headers: Record<string, string>, token: string, sessionId: string): Promise<void> {
  while (true) {
    const res = await fetch(`${baseUrl}/intelligence/api/wait`, {
      method: "POST",
      headers,
      body: JSON.stringify({ token, sessionId }),
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 404) throw new Error("Alfred forgot this session");
    if (!res.ok) throw new Error(`Wait failed (${res.status})`);
    const payload = (await res.json()) as {
      command?: { id: string; method: string; path: string; body?: Record<string, unknown> } | null;
    };
    const command = payload.command;
    if (!command) continue;
    const result = await dispatch(config, command.method, command.path, command.body ?? {});
    await fetch(`${baseUrl}/intelligence/api/result`, {
      method: "POST",
      headers,
      body: JSON.stringify({ token, sessionId, id: command.id, status: result.status, body: result.body }),
      signal: AbortSignal.timeout(20_000),
    });
  }
}

async function main(): Promise<void> {
  const config = configFromEnv();
  if (!config.token) {
    config.token = randomBytes(24).toString("hex");
    log("No token was set. This process will use the one below. Put it in Alfred → Intelligence Box.");
    log(config.token);
  }
  await mkdir(config.modelsRoot, { recursive: true });
  const server = createDaemonServer(config);
  await new Promise<void>((resolve) => server.listen(config.listenPort, "0.0.0.0", () => resolve()));
  log(`Listening on 0.0.0.0:${config.listenPort}`);
  log(`Models: ${config.modelsRoot}`);
  log(`llama-server: ${config.llamaServerPath}`);
  if (process.platform === "darwin") {
    const omlx = await ensureOmlx(config.modelsRoot);
    log(omlx.message);
  }
  void attachLoop(config);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

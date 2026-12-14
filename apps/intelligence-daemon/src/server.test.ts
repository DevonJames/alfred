import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { createDaemonServer, type DaemonConfig } from "./server.js";

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(() => resolve(undefined)))));
});

async function listen(config: DaemonConfig): Promise<number> {
  const server = createDaemonServer(config);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return address.port;
}

describe("intelligence daemon http", () => {
  it("requires the bearer token and reports health", async () => {
    const root = await mkdtemp(join(tmpdir(), "alfred-daemon-"));
    const port = await listen({
      token: "secret-token",
      listenPort: 0,
      modelsRoot: root,
      llamaServerPath: "llama-server",
      statePath: join(root, ".alfred-running.json"),
    });
    const health = await fetch(`http://127.0.0.1:${port}/v1/health`);
    expect(health.status).toBe(401);
    const authed = await fetch(`http://127.0.0.1:${port}/v1/health`, {
      headers: { authorization: "Bearer secret-token" },
    });
    expect(authed.status).toBe(200);
    const body = (await authed.json()) as { ok: boolean; version: string };
    expect(body.ok).toBe(true);
    expect(body.version).toBe("0.2.0");
    await rm(root, { recursive: true, force: true });
  });
});

/**
 * Last line of defense for local-only mode. Call sites should prefer the
 * local model themselves. Anything that still targets a cloud model host
 * fails here instead of sending the prompt off the machine.
 */
import { isLocalOnly } from "@alfred/core";

const CLOUD_MODEL_HOSTS = new Set([
  "api.openai.com",
  "api.x.ai",
  "api.elevenlabs.io",
  "api.deepgram.com",
]);

export function isCloudModelHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return CLOUD_MODEL_HOSTS.has(host) || host.endsWith(".openai.azure.com");
}

export class LocalOnlyViolation extends Error {
  constructor(hostname: string) {
    super(`Local-only mode is on, so Alfred will not call ${hostname}.`);
    this.name = "LocalOnlyViolation";
  }
}

export function assertCloudModelAllowed(url: string): void {
  if (!isLocalOnly()) return;
  let hostname = "";
  try {
    hostname = new URL(url).hostname;
  } catch {
    return;
  }
  if (isCloudModelHost(hostname)) throw new LocalOnlyViolation(hostname);
}

let installed = false;

/** Wrap global fetch once. Safe to call from every process entrypoint. */
export function installCloudModelGuard(): void {
  if (installed) return;
  installed = true;
  const original = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    assertCloudModelAllowed(url);
    return original(input, init);
  }) as typeof fetch;
}

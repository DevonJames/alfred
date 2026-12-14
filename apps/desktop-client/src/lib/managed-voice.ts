/**
 * The friend app starts one desktop process. That process starts the GPT-Live
 * worker after setup, with credentials only in the child environment.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";

let child: ChildProcess | null = null;

export function managedVoiceEnabled(): boolean {
  return process.env.ALFRED_MANAGED_VOICE === "1";
}

export function voiceRunning(): boolean {
  return child != null && child.exitCode == null && !child.killed;
}

function voiceEntry(): string {
  const fromEnv = process.env.ALFRED_VOICE_ENTRY?.trim();
  if (fromEnv) return resolve(fromEnv);
  const sibling = resolve(process.cwd(), "../voice/dist/main-live.js");
  if (existsSync(sibling)) return sibling;
  return resolve(process.cwd(), "../voice-agent/src/main-live.ts");
}

export function startManagedVoice(): void {
  if (!managedVoiceEnabled() || voiceRunning()) return;
  const entry = voiceEntry();
  const args = entry.endsWith(".ts") ? ["--import", "tsx", entry, "start"] : [entry, "start"];
  console.log(`[voice] starting ${entry}`);
  child = spawn(process.execPath, args, {
    cwd: dirname(dirname(entry)),
    env: process.env,
    stdio: "inherit",
  });
  child.on("exit", (code, signal) => {
    console.log(`[voice] stopped code=${code ?? ""} signal=${signal ?? ""}`);
    child = null;
  });
}

export function stopManagedVoice(): void {
  if (!child || child.killed) return;
  child.kill("SIGTERM");
}

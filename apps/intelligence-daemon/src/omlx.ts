/**
 * oMLX is the Mac inference server. It serves MLX models through an
 * OpenAI-compatible API. llama.cpp cannot run those files.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, openSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

export const OMLX_PORT = Number(process.env.OMLX_PORT || 8000);

export const MAC_MODELS = [
  {
    repo: "mlx-community/Qwen3.6-35B-A3B-4bit",
    role: "fast",
    enableThinking: false,
  },
  {
    repo: "mlx-community/Qwen3.8-27B-4bit",
    role: "reason",
    enableThinking: true,
  },
] as const;

export type OmlxModel = {
  id: string;
  name: string;
  loaded: boolean;
  bytes: number;
};

export type OmlxTask = {
  id: string;
  repo: string;
  status: "queued" | "running" | "completed" | "failed";
  progress: number;
  message: string;
};

export function omlxBase(): string {
  return (process.env.OMLX_URL || `http://127.0.0.1:${OMLX_PORT}`).replace(/\/$/, "");
}

export function modelUrlId(id: string): string {
  return id.split("/").map((part) => encodeURIComponent(part)).join("/");
}

function authHeaders(): Record<string, string> {
  const key = process.env.OMLX_API_KEY?.trim();
  const headers: Record<string, string> = { accept: "application/json" };
  if (key) headers.authorization = `Bearer ${key}`;
  return headers;
}

export function normalizeOmlxModels(payload: unknown): OmlxModel[] {
  const record = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const list = Array.isArray(payload) ? payload : record.models ?? record.data ?? [];
  if (!Array.isArray(list)) return [];
  return list
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const row = item as Record<string, unknown>;
      const id = String(row.id || row.model_id || row.name || "").trim();
      if (!id) return null;
      const state = String(row.state || row.status || "").toLowerCase();
      const loaded = row.loaded === true || row.is_loaded === true || state === "loaded";
      const bytes = Number(row.estimated_size || row.bytes || row.size_bytes || row.size || row.disk_size || 0);
      const name = String(row.display_name || row.name || id);
      return { id, name, loaded, bytes: Number.isFinite(bytes) ? bytes : 0 };
    })
    .filter((item): item is OmlxModel => !!item);
}

export function normalizeOmlxTasks(payload: unknown): OmlxTask[] {
  const record = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const list = Array.isArray(payload) ? payload : record.tasks ?? record.data ?? [];
  if (!Array.isArray(list)) return [];
  return list
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const row = item as Record<string, unknown>;
      const id = String(row.id || row.task_id || "").trim();
      const repo = String(row.repo_id || row.repo || row.model || "").trim();
      if (!id && !repo) return null;
      const raw = String(row.status || row.state || "running").toLowerCase();
      const status = raw.includes("fail") || raw.includes("error")
        ? "failed"
        : raw.includes("done") || raw.includes("complete") || raw.includes("success")
          ? "completed"
          : raw.includes("queue") || raw.includes("pend")
            ? "queued"
            : "running";
      const downloaded = Number(row.downloaded || row.bytes_downloaded || 0);
      const total = Number(row.total || row.bytes_total || row.size || 0);
      const fraction = Number(row.progress ?? (total > 0 ? downloaded / total : status === "completed" ? 1 : 0));
      return {
        id: id || repo,
        repo: repo || id,
        status,
        progress: Math.max(0, Math.min(1, fraction > 1 ? fraction / 100 : fraction)),
        message: String(row.message || row.detail || raw),
      } as OmlxTask;
    })
    .filter((item): item is OmlxTask => !!item);
}

async function call(path: string, init: RequestInit = {}): Promise<{ ok: boolean; status: number; body: unknown }> {
  const headers = { ...authHeaders(), ...(init.body ? { "content-type": "application/json" } : {}), ...(init.headers || {}) };
  try {
    const res = await fetch(`${omlxBase()}${path}`, { ...init, headers, signal: AbortSignal.timeout(20_000) });
    const body = (await res.json().catch(() => ({}))) as unknown;
    return { ok: res.ok, status: res.status, body };
  } catch (err) {
    return { ok: false, status: 0, body: { error: err instanceof Error ? err.message : String(err) } };
  }
}

export async function omlxReachable(): Promise<boolean> {
  const res = await call("/v1/models");
  return res.ok;
}

function omlxCommand(): string {
  if (process.env.OMLX_BIN?.trim()) return process.env.OMLX_BIN.trim();
  const home = process.env.HOME || "";
  const candidates = [
    join(home, ".omlx/bin/omlx"),
    join(home, ".omlx-venv/bin/omlx"),
    "/opt/homebrew/bin/omlx",
  ];
  return candidates.find((candidate) => existsSync(candidate)) || "omlx";
}

let serverProcess: ChildProcess | null = null;

export async function ensureOmlx(modelDir: string): Promise<{ ok: boolean; message: string }> {
  if (await omlxReachable()) return { ok: true, message: "oMLX is already running" };
  if (process.platform !== "darwin") return { ok: false, message: "oMLX runs on a Mac" };
  await mkdir(modelDir, { recursive: true });
  await mkdir(join(modelDir, ".logs"), { recursive: true });
  const logFd = openSync(join(modelDir, ".logs", "omlx.log"), "a");
  try {
    serverProcess = spawn(
      omlxCommand(),
      ["serve", "--model-dir", modelDir, "--host", "127.0.0.1", "--port", String(OMLX_PORT)],
      { detached: true, stdio: ["ignore", logFd, logFd] },
    );
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
  serverProcess.unref();
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    if (await omlxReachable()) return { ok: true, message: `oMLX listening on ${omlxBase()}` };
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return { ok: false, message: "oMLX did not answer on port " + OMLX_PORT };
}

export async function listOmlxModels(): Promise<OmlxModel[]> {
  const admin = await call("/admin/api/models");
  if (admin.ok) return normalizeOmlxModels(admin.body);
  const pub = await call("/v1/models");
  if (!pub.ok) return [];
  return normalizeOmlxModels(pub.body);
}

export async function listOmlxTasks(): Promise<OmlxTask[]> {
  const res = await call("/admin/api/hf/tasks");
  if (!res.ok) return [];
  return normalizeOmlxTasks(res.body);
}

export async function downloadOmlxModel(repo: string): Promise<{ ok: boolean; message: string; id?: string }> {
  const res = await call("/admin/api/hf/download", { method: "POST", body: JSON.stringify({ repo_id: repo }) });
  if (!res.ok) {
    const detail = res.body && typeof res.body === "object" ? JSON.stringify(res.body) : "";
    return { ok: false, message: detail || `Download failed (${res.status})` };
  }
  const body = res.body as { id?: string; task_id?: string };
  return { ok: true, message: `Downloading ${repo}`, id: body.id || body.task_id };
}

export async function loadOmlxModel(id: string): Promise<{ ok: boolean; message: string }> {
  const res = await call(`/admin/api/models/${modelUrlId(id)}/load`, { method: "POST", body: "{}" });
  if (res.ok) return { ok: true, message: `Loading ${id}` };
  const fallback = await call(`/v1/models/${modelUrlId(id)}/load`, { method: "POST", body: "{}" });
  if (fallback.ok) return { ok: true, message: `Loading ${id}` };
  return { ok: false, message: `Could not load ${id} (${res.status})` };
}

export async function unloadOmlxModel(id: string): Promise<{ ok: boolean; message: string }> {
  const res = await call(`/admin/api/models/${modelUrlId(id)}/unload`, { method: "POST", body: "{}" });
  if (res.ok) return { ok: true, message: `Unloaded ${id}` };
  return { ok: false, message: `Could not unload ${id} (${res.status})` };
}

export function thinkingForModel(modelId: string): { enable_thinking: boolean; reasoning_effort?: string } {
  if (/27b/i.test(modelId)) return { enable_thinking: true, reasoning_effort: "medium" };
  return { enable_thinking: false };
}

export async function applyThinkingDefault(id: string): Promise<void> {
  const thinking = thinkingForModel(id);
  await call(`/admin/api/models/${modelUrlId(id)}/settings`, {
    method: "PUT",
    body: JSON.stringify({ enable_thinking: thinking.enable_thinking }),
  });
}

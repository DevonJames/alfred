/**
 * Inventory and llama-server processes.
 * The server binds to loopback. Alfred reaches it through this daemon,
 * which is the only process that accepts a token from the network.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { openSync, readdirSync, statSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { hostname, networkInterfaces } from "node:os";
import { basename, join, relative } from "node:path";
import { expandHome, resolveInside } from "./paths.js";

export type RunningModel = {
  id: string;
  pid: number;
  port: number;
  path: string;
  mmprojPath?: string;
  contextSize: number;
  gpuLayers: number;
  startedAt: string;
  logPath: string;
};

export type ModelRecord = {
  id: string;
  name: string;
  path: string;
  bytes: number;
  mmprojPath?: string;
  running: boolean;
  port?: number;
  pid?: number;
  contextSize?: number;
  health: "stopped" | "starting" | "healthy" | "unhealthy";
  lastFailure?: string;
};

export type DaemonPaths = {
  modelsRoot: string;
  llamaServerPath: string;
  statePath: string;
};

export function daemonPathsFromEnv(): DaemonPaths {
  const modelsRoot = expandHome(process.env.INTELLIGENCE_MODELS_ROOT || join(process.env.HOME || "/tmp", "alfred-models"));
  return {
    modelsRoot,
    llamaServerPath: expandHome(process.env.LLAMA_SERVER_PATH || "llama-server"),
    statePath: join(modelsRoot, ".alfred-running.json"),
  };
}

export async function loadRunning(statePath: string): Promise<RunningModel[]> {
  try {
    const parsed = JSON.parse(await readFile(statePath, "utf8")) as { running?: RunningModel[] };
    return Array.isArray(parsed.running) ? parsed.running : [];
  } catch {
    return [];
  }
}

export async function saveRunning(statePath: string, running: RunningModel[]): Promise<void> {
  await mkdir(join(statePath, ".."), { recursive: true });
  await writeFile(statePath, `${JSON.stringify({ running }, null, 2)}\n`, "utf8");
}

function walkGguf(root: string, dir: string, out: string[]): void {
  let entries: string[] = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.startsWith(".")) continue;
    const full = join(dir, entry);
    let info;
    try {
      info = statSync(full);
    } catch {
      continue;
    }
    if (info.isDirectory()) walkGguf(root, full, out);
    else if (entry.toLowerCase().endsWith(".gguf")) out.push(full);
  }
}

function isMmproj(file: string): boolean {
  return /mmproj|mm-projector|projector/i.test(basename(file));
}

export function listModels(root: string, running: RunningModel[]): ModelRecord[] {
  const files: string[] = [];
  walkGguf(root, root, files);
  const mains = files.filter((file) => !isMmproj(file));
  const projectors = files.filter((file) => isMmproj(file));
  return mains.map((file) => {
    const rel = relative(root, file);
    const id = rel.replace(/\.gguf$/i, "");
    const stem = basename(file).replace(/\.gguf$/i, "").replace(/-(q\d[^.]*)/i, "");
    const mmproj = projectors.find((candidate) => basename(candidate).toLowerCase().includes(stem.toLowerCase().slice(0, 12)));
    const live = running.find((item) => item.id === id);
    const info = statSync(file);
    return {
      id,
      name: basename(file, ".gguf"),
      path: file,
      bytes: info.size,
      mmprojPath: mmproj,
      running: !!live,
      port: live?.port,
      pid: live?.pid,
      contextSize: live?.contextSize,
      health: live ? "starting" : "stopped",
    };
  });
}

export async function refreshHealth(models: ModelRecord[]): Promise<ModelRecord[]> {
  return Promise.all(
    models.map(async (model) => {
      if (!model.running || !model.port) return model;
      try {
        const res = await fetch(`http://127.0.0.1:${model.port}/health`, { signal: AbortSignal.timeout(1500) });
        return { ...model, health: res.ok ? "healthy" : "unhealthy" } as ModelRecord;
      } catch {
        return { ...model, health: "unhealthy" } as ModelRecord;
      }
    }),
  );
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function pruneDead(statePath: string, running: RunningModel[]): Promise<RunningModel[]> {
  const live = running.filter((item) => item.pid > 0 && alive(item.pid));
  if (live.length !== running.length) await saveRunning(statePath, live);
  return live;
}

export type StartRequest = {
  modelId: string;
  path: string;
  port: number;
  contextSize?: number;
  gpuLayers?: number;
  mmprojPath?: string;
  gpuIds?: number[];
};

const children = new Map<number, ChildProcess>();

export async function startModel(paths: DaemonPaths, running: RunningModel[], req: StartRequest): Promise<{ ok: boolean; message: string; running: RunningModel[] }> {
  const modelPath = resolveInside(paths.modelsRoot, req.path);
  if (!modelPath) return { ok: false, message: "Model path is outside the models root", running };
  const mmproj = req.mmprojPath ? resolveInside(paths.modelsRoot, req.mmprojPath) : null;
  if (req.mmprojPath && !mmproj) return { ok: false, message: "Projector path is outside the models root", running };
  const contextSize = req.contextSize && req.contextSize > 0 ? Math.floor(req.contextSize) : 8192;
  const gpuLayers = Number.isFinite(req.gpuLayers) ? Math.floor(req.gpuLayers!) : 99;
  const logPath = join(paths.modelsRoot, ".logs", `${req.port}.log`);
  await mkdir(join(paths.modelsRoot, ".logs"), { recursive: true });
  const args = [
    "-m",
    modelPath,
    "-c",
    String(contextSize),
    "-ngl",
    String(gpuLayers),
    "--host",
    "127.0.0.1",
    "--port",
    String(req.port),
  ];
  if (mmproj) args.push("--mmproj", mmproj);
  const logFd = openSync(logPath, "a");
  const env = { ...process.env };
  if (req.gpuIds?.length) env.CUDA_VISIBLE_DEVICES = req.gpuIds.join(",");
  let child: ChildProcess;
  try {
    child = spawn(paths.llamaServerPath, args, {
      detached: true,
      stdio: ["ignore", logFd, logFd],
      env,
    });
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err), running };
  }
  child.unref();
  const pid = child.pid ?? 0;
  if (!pid) return { ok: false, message: "llama-server did not start", running };
  children.set(pid, child);
  const next = running.filter((item) => item.id !== req.modelId);
  next.push({
    id: req.modelId,
    pid,
    port: req.port,
    path: modelPath,
    mmprojPath: mmproj ?? undefined,
    contextSize,
    gpuLayers,
    startedAt: new Date().toISOString(),
    logPath,
  });
  await saveRunning(paths.statePath, next);
  return { ok: true, message: `Started on 127.0.0.1:${req.port}`, running: next };
}

export async function stopModel(paths: DaemonPaths, running: RunningModel[], modelId: string): Promise<{ ok: boolean; message: string; running: RunningModel[] }> {
  const current = running.find((item) => item.id === modelId);
  if (!current) return { ok: true, message: "Already stopped", running };
  try {
    process.kill(current.pid, "SIGTERM");
  } catch {
    /* already gone */
  }
  children.get(current.pid)?.kill("SIGTERM");
  const next = running.filter((item) => item.id !== modelId);
  await saveRunning(paths.statePath, next);
  return { ok: true, message: "Stopped", running: next };
}

export async function deleteModelFile(root: string, modelPath: string): Promise<{ ok: boolean; message: string }> {
  const resolved = resolveInside(root, modelPath);
  if (!resolved) return { ok: false, message: "Path is outside the models root" };
  await rm(resolved, { force: true });
  return { ok: true, message: "Deleted" };
}

export function machineListenUrls(port: number): string[] {
  const urls = [`http://127.0.0.1:${port}`];
  const nets = Object.values(networkInterfaces());
  for (const entries of nets) {
    for (const entry of entries ?? []) {
      const v4 = entry.family === "IPv4";
      if (v4 && !entry.internal) urls.push(`http://${entry.address}:${port}`);
    }
  }
  return [...new Set(urls)];
}

export function machineHostname(): string {
  return hostname();
}

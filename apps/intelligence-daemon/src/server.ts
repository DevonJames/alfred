import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { displayStatus, writeDisplay } from "./display.js";
import { estimateModelGiB, fitIsOk, fitLabel, parseParamsBillions, recommendQuant } from "./evaluate.js";
import { getJob, listJobs, startInstall } from "./jobs.js";
import {
  daemonPathsFromEnv,
  deleteModelFile,
  listModels,
  loadRunning,
  machineHostname,
  machineListenUrls,
  pruneDead,
  refreshHealth,
  startModel,
  stopModel,
  type DaemonPaths,
  type RunningModel,
} from "./runtime.js";
import {
  applyThinkingDefault,
  downloadOmlxModel,
  ensureOmlx,
  listOmlxModels,
  listOmlxTasks,
  loadOmlxModel,
  omlxReachable,
  MAC_MODELS,
  omlxBase,
  thinkingForModel,
  unloadOmlxModel,
  type OmlxModel,
} from "./omlx.js";
import { gpuMemoryGiB, systemStats } from "./stats.js";

export type DaemonConfig = DaemonPaths & {
  token: string;
  listenPort: number;
};

type JsonResult = { status: number; body: unknown };

function tokenOk(header: string | undefined, token: string): boolean {
  const presented = header?.replace(/^Bearer\s+/i, "").trim() ?? "";
  const left = Buffer.from(presented);
  const right = Buffer.from(token);
  if (!token || left.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  if (!chunks.length) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

async function withRunning<T>(config: DaemonConfig, fn: (running: RunningModel[]) => Promise<T>): Promise<T> {
  const running = await pruneDead(config.statePath, await loadRunning(config.statePath));
  return fn(running);
}

export async function dispatch(config: DaemonConfig, method: string, path: string, body: Record<string, unknown>): Promise<JsonResult> {
  if (method === "GET" && path === "/v1/health") {
    return { status: 200, body: { ok: true, version: "0.2.0", hostname: machineHostname() } };
  }
  if (method === "GET" && path === "/v1/system/stats") {
    const stats = await systemStats(config.modelsRoot);
    return { status: 200, body: stats };
  }
  if (method === "GET" && path === "/v1/models") {
    const gguf = await withRunning(config, async (running) => refreshHealth(listModels(config.modelsRoot, running)));
    const omlx = await omlxInventory();
    return {
      status: 200,
      body: {
        models: [...omlx.models, ...gguf],
        listenUrls: machineListenUrls(config.listenPort),
        runtime: omlx.runtime,
      },
    };
  }
  if (method === "GET" && path === "/v1/jobs") {
    const downloads = await listOmlxTasks().catch(() => []);
    const jobs = [
      ...downloads.map((task) => ({
        id: task.id,
        type: "install",
        status: task.status,
        modelId: task.repo,
        progress: task.progress,
        message: task.message,
        bytesDownloaded: 0,
        bytesTotal: 0,
        startedAt: "",
      })),
      ...listJobs(),
    ];
    return { status: 200, body: { jobs } };
  }
  if (method === "GET" && path.startsWith("/v1/jobs/")) {
    const job = getJob(decodeURIComponent(path.slice("/v1/jobs/".length)));
    if (!job) return { status: 404, body: { error: "Job not found" } };
    return { status: 200, body: job };
  }
  if (method === "GET" && path === "/v1/display/status") {
    return { status: 200, body: displayStatus() };
  }
  if (method === "POST" && path === "/v1/display/render-status") {
    const stats = await systemStats(config.modelsRoot);
    const gpu = stats.gpus[0];
    const text = [
      "ALFRED",
      `CPU ${stats.cpu.usagePercent ?? 0}%`,
      `RAM ${stats.memory.usagePercent}%`,
      gpu ? `GPU ${gpu.utilizationPercent ?? 0}%` : "GPU n/a",
    ].join(" | ");
    return { status: 200, body: writeDisplay(text) };
  }
  if (method === "POST" && path === "/v1/models/evaluate") {
    const model = String(body.model || "");
    const contextSize = Number(body.contextSize || 8192);
    const stats = await systemStats(config.modelsRoot);
    const available = Number(body.availableGiB || gpuMemoryGiB(stats));
    const params = Number(body.paramsBillions || parseParamsBillions(model));
    if (!params) {
      return {
        status: 200,
        body: {
          ok: false,
          source: "estimate",
          error: "Add the parameter count, such as 7B, or pass paramsBillions.",
          availableGiB: available,
        },
      };
    }
    const quantization = String(body.quantization || "");
    const recommendation = quantization
      ? {
          quantization,
          neededGiB: estimateModelGiB(params, quantization, contextSize),
          fit: fitLabel(available, estimateModelGiB(params, quantization, contextSize)),
        }
      : recommendQuant(params, available, contextSize);
    return {
      status: 200,
      body: {
        ok: fitIsOk(recommendation.fit),
        source: "estimate",
        availableGiB: available,
        paramsBillions: params,
        ...recommendation,
      },
    };
  }
  if (method === "POST" && path === "/v1/models/install-mac") {
    const ready = await ensureOmlx(config.modelsRoot);
    if (!ready.ok) return { status: 503, body: { error: ready.message } };
    const started = [];
    for (const model of MAC_MODELS) {
      const result = await downloadOmlxModel(model.repo);
      started.push({ repo: model.repo, role: model.role, ...result });
    }
    return { status: 202, body: { ok: started.every((item) => item.ok), started } };
  }
  if (method === "POST" && path === "/v1/models/install") {
    const modelId = String(body.modelId || "").trim();
    const sourceRef = String(body.sourceRef || "").trim();
    const sourceType = body.sourceType === "url" || body.sourceType === "local_path" ? body.sourceType : "huggingface";
    if (!modelId || !sourceRef) return { status: 400, body: { error: "modelId and sourceRef are required" } };
    const fileName = body.fileName ? String(body.fileName) : "";
    if (process.platform === "darwin" && sourceType === "huggingface" && !fileName.toLowerCase().endsWith(".gguf")) {
      const ready = await ensureOmlx(config.modelsRoot);
      if (!ready.ok) return { status: 503, body: { error: ready.message } };
      const result = await downloadOmlxModel(sourceRef);
      return { status: result.ok ? 202 : 502, body: result };
    }
    const started = startInstall({
      modelsRoot: config.modelsRoot,
      modelId,
      sourceType,
      sourceRef,
      fileName: body.fileName ? String(body.fileName) : undefined,
    });
    return { status: 202, body: started };
  }
  if (method === "POST" && path === "/v1/models/start") {
    const modelId = String(body.modelId || "").trim();
    const modelPath = String(body.path || "").trim();
    const port = Number(body.port || 0);
    if (String(body.engine || "") === "omlx" || modelPath.startsWith("omlx:")) {
      const ready = await ensureOmlx(config.modelsRoot);
      if (!ready.ok) return { status: 503, body: { error: ready.message } };
      const result = await loadOmlxModel(modelId);
      if (result.ok) await applyThinkingDefault(modelId);
      return { status: result.ok ? 200 : 502, body: result };
    }
    if (!modelId || !modelPath || !port) return { status: 400, body: { error: "modelId, path, and port are required" } };
    const result = await withRunning(config, (running) =>
      startModel(config, running, {
        modelId,
        path: modelPath,
        port,
        contextSize: Number(body.contextSize || 8192),
        gpuLayers: Number(body.gpuLayers ?? 99),
        mmprojPath: body.mmprojPath ? String(body.mmprojPath) : undefined,
        gpuIds: Array.isArray(body.gpuIds) ? body.gpuIds.map((id) => Number(id)).filter((id) => Number.isFinite(id)) : undefined,
      }),
    );
    return { status: result.ok ? 200 : 400, body: { ok: result.ok, message: result.message } };
  }
  if (method === "POST" && path === "/v1/models/stop") {
    const modelId = String(body.modelId || "").trim();
    if (!modelId) return { status: 400, body: { error: "modelId is required" } };
    const omlx = await listOmlxModels().catch(() => []);
    if (omlx.some((model) => model.id === modelId)) {
      const result = await unloadOmlxModel(modelId);
      return { status: result.ok ? 200 : 502, body: result };
    }
    const result = await withRunning(config, (running) => stopModel(config, running, modelId));
    return { status: 200, body: { ok: result.ok, message: result.message } };
  }
  if (method === "POST" && path === "/v1/models/delete") {
    const modelPath = String(body.path || "").trim();
    if (!modelPath) return { status: 400, body: { error: "path is required" } };
    const result = await deleteModelFile(config.modelsRoot, modelPath);
    return { status: result.ok ? 200 : 400, body: result };
  }
  if (method === "POST" && (path === "/v1/chat/completions" || path === "/v1/embeddings")) {
    return proxyBuffered(config, path, { ...body, stream: false });
  }
  if (method === "GET" && path === "/v1/models/health") {
    const modelId = String(body.modelId || "");
    const models = await withRunning(config, async (running) => refreshHealth(listModels(config.modelsRoot, running)));
    const model = models.find((item) => item.id === modelId);
    if (!model) return { status: 404, body: { status: "unknown" } };
    return { status: 200, body: { status: model.health, port: model.port } };
  }
  return { status: 404, body: { error: "Not found" } };
}

async function omlxInventory(): Promise<{
  models: Array<Record<string, unknown>>;
  runtime: { name: string; ok: boolean; message?: string; url?: string };
}> {
  if (process.platform !== "darwin") return { models: [], runtime: { name: "llama", ok: true } };
  if (!(await omlxReachable())) {
    return { models: [], runtime: { name: "omlx", ok: false, message: "oMLX is not running" } };
  }
  const models = await listOmlxModels().catch(() => [] as OmlxModel[]);
  return {
    models: models
      .slice()
      .sort((a, b) => b.bytes - a.bytes)
      .map((model) => ({
        id: model.id,
        name: model.name,
        path: `omlx:${model.id}`,
        bytes: model.bytes,
        running: model.loaded,
        health: model.loaded ? "healthy" : "stopped",
        engine: "omlx",
      })),
    runtime: { name: "omlx", ok: true, url: omlxBase() },
  };
}

async function resolveUpstream(
  config: DaemonConfig,
  path: "/v1/chat/completions" | "/v1/embeddings",
  body: Record<string, unknown>,
): Promise<{ url: string; body: Record<string, unknown> } | { error: string }> {
  let requested = String(body.model || "").replace(/^local:/, "");
  const omlx = await listOmlxModels().catch(() => [] as OmlxModel[]);
  const same = (model: OmlxModel) =>
    model.id === requested ||
    model.name === requested ||
    model.id.endsWith(`/${requested}`) ||
    requested.endsWith(`/${model.id}`);
  const hit =
    omlx.find(same) ||
    (!requested || requested === "local"
      ? omlx.find((model) => model.loaded) || omlx.find((model) => /35B-A3B/i.test(model.id))
      : undefined);
  if (hit || requested.startsWith("mlx-community/") || requested.startsWith("omlx:")) {
    const id = (hit?.id || requested).replace(/^omlx:/, "");
    if (!hit?.loaded) {
      const loaded = await loadOmlxModel(id);
      if (!loaded.ok && path === "/v1/chat/completions") return { error: loaded.message };
    }
    const thinking = thinkingForModel(id);
    const prior =
      body.chat_template_kwargs && typeof body.chat_template_kwargs === "object"
        ? (body.chat_template_kwargs as Record<string, unknown>)
        : {};
    return {
      url: `${omlxBase()}${path}`,
      body: { ...body, model: id, chat_template_kwargs: { ...prior, ...thinking } },
    };
  }
  const running = await pruneDead(config.statePath, await loadRunning(config.statePath));
  const target = running.find((item) => item.id === requested) ?? running[0];
  if (!target) return { error: "No local model is running" };
  return { url: `http://127.0.0.1:${target.port}${path}`, body: { ...body, model: requested || target.id } };
}

async function proxyBuffered(
  config: DaemonConfig,
  path: "/v1/chat/completions" | "/v1/embeddings",
  body: Record<string, unknown>,
): Promise<JsonResult> {
  const target = await resolveUpstream(config, path, { ...body, stream: false });
  if ("error" in target) return { status: 503, body: { error: { message: target.error } } };
  const upstream = await fetch(target.url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(target.body),
    signal: AbortSignal.timeout(path === "/v1/chat/completions" ? 600_000 : 60_000),
  });
  const payload = (await upstream.json().catch(() => ({}))) as unknown;
  return { status: upstream.status, body: payload };
}

async function proxyModel(config: DaemonConfig, req: IncomingMessage, res: ServerResponse, path: "/v1/chat/completions" | "/v1/embeddings"): Promise<void> {
  const body = await readBody(req);
  const target = await resolveUpstream(config, path, body);
  if ("error" in target) {
    send(res, 503, { error: { message: target.error } });
    return;
  }
  const upstream = await fetch(target.url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(target.body),
    signal: AbortSignal.timeout(path === "/v1/chat/completions" ? 600_000 : 60_000),
  });
  const type = upstream.headers.get("content-type") || "application/json";
  res.writeHead(upstream.status, { "content-type": type, "cache-control": "no-store" });
  if (upstream.body) {
    const reader = upstream.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
  }
  res.end();
}

export function createDaemonServer(config: DaemonConfig): Server {
  return createServer(async (req, res) => {
    try {
      if (!tokenOk(req.headers.authorization, config.token)) {
        send(res, 401, { error: "Unauthorized" });
        return;
      }
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const path = url.pathname;
      const method = req.method || "GET";
      if (method === "POST" && (path === "/v1/chat/completions" || path === "/v1/embeddings")) {
        await proxyModel(config, req, res, path);
        return;
      }
      const body = method === "GET" ? Object.fromEntries(url.searchParams.entries()) : await readBody(req);
      const result = await dispatch(config, method, path, body);
      send(res, result.status, result.body);
    } catch (err) {
      send(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });
}

export function configFromEnv(): DaemonConfig {
  const token = process.env.INTELLIGENCE_DAEMON_TOKEN?.trim() || process.env.ALFRED_WORKSTATION_TOKEN?.trim() || "";
  return {
    ...daemonPathsFromEnv(),
    token,
    listenPort: Number(process.env.INTELLIGENCE_DAEMON_PORT || 9097),
  };
}

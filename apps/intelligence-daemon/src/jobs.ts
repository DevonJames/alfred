import { createWriteStream } from "node:fs";
import { mkdir, rename, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { resolveInside } from "./paths.js";

export type JobStatus = "queued" | "running" | "completed" | "failed";

export type InstallJob = {
  id: string;
  type: "install";
  status: JobStatus;
  modelId: string;
  progress: number;
  message: string;
  bytesDownloaded: number;
  bytesTotal: number;
  error?: string;
  startedAt: string;
  completedAt?: string;
};

const jobs = new Map<string, InstallJob>();

export function listJobs(): InstallJob[] {
  return [...jobs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export function getJob(id: string): InstallJob | undefined {
  return jobs.get(id);
}

function fileUrl(repo: string, fileName: string): string {
  const segments = fileName.split("/").map((part) => encodeURIComponent(part));
  return `https://huggingface.co/${repo}/resolve/main/${segments.join("/")}`;
}

export function startInstall(opts: {
  modelsRoot: string;
  modelId: string;
  sourceType: "huggingface" | "url" | "local_path";
  sourceRef: string;
  fileName?: string;
}): { jobId: string } {
  const job: InstallJob = {
    id: randomUUID(),
    type: "install",
    status: "queued",
    modelId: opts.modelId,
    progress: 0,
    message: "Queued",
    bytesDownloaded: 0,
    bytesTotal: 0,
    startedAt: new Date().toISOString(),
  };
  jobs.set(job.id, job);
  void runInstall(job, opts).catch((err) => {
    job.status = "failed";
    job.error = err instanceof Error ? err.message : String(err);
    job.message = job.error;
    job.completedAt = new Date().toISOString();
  });
  return { jobId: job.id };
}

async function runInstall(
  job: InstallJob,
  opts: {
    modelsRoot: string;
    modelId: string;
    sourceType: "huggingface" | "url" | "local_path";
    sourceRef: string;
    fileName?: string;
  },
): Promise<void> {
  job.status = "running";
  const fileName = opts.fileName?.trim() || opts.modelId;
  const destination = resolveInside(opts.modelsRoot, join(opts.modelId, fileName));
  if (!destination) throw new Error("Destination escaped the models root");
  if (opts.sourceType === "local_path") {
    const source = resolveInside(opts.modelsRoot, opts.sourceRef);
    if (!source) throw new Error("Local path is outside the models root");
    await stat(source);
    job.progress = 1;
    job.status = "completed";
    job.message = "File is already in the models root";
    job.completedAt = new Date().toISOString();
    return;
  }
  const url = opts.sourceType === "url" ? opts.sourceRef : fileUrl(opts.sourceRef, fileName);
  if (!/^https:\/\//i.test(url)) throw new Error("Only https downloads are accepted");
  job.message = "Downloading";
  await mkdir(dirname(destination), { recursive: true });
  const temp = `${destination}.partial`;
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status})`);
  const total = Number(res.headers.get("content-length") || 0);
  job.bytesTotal = Number.isFinite(total) ? total : 0;
  const stream = createWriteStream(temp);
  const reader = res.body.getReader();
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    job.bytesDownloaded = received;
    if (job.bytesTotal > 0) job.progress = Math.min(0.99, received / job.bytesTotal);
    if (!stream.write(value)) {
      await new Promise<void>((resolvePromise) => stream.once("drain", () => resolvePromise()));
    }
  }
  await new Promise<void>((resolvePromise, reject) => {
    stream.end(() => resolvePromise());
    stream.on("error", reject);
  });
  await rename(temp, destination);
  job.progress = 1;
  job.status = "completed";
  job.message = "Installed";
  job.completedAt = new Date().toISOString();
}

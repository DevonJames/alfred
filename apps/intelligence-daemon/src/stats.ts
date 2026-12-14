import { execFileSync, spawn } from "node:child_process";
import { statfsSync } from "node:fs";
import { cpus, freemem, hostname, loadavg, platform, totalmem } from "node:os";

export type SystemStats = {
  timestamp: string;
  hostname: string;
  cpu: {
    model?: string;
    cores: number;
    usagePercent?: number;
    loadAverage: number[];
  };
  memory: {
    totalBytes: number;
    usedBytes: number;
    freeBytes: number;
    usagePercent: number;
  };
  gpus: Array<{
    index: number;
    name: string;
    temperatureC?: number;
    utilizationPercent?: number;
    memoryUsedMb?: number;
    memoryTotalMb?: number;
  }>;
  disks: Array<{
    path: string;
    totalBytes: number;
    usedBytes: number;
    freeBytes: number;
    usagePercent: number;
  }>;
};

let previousCpu = cpus().map((cpu) => cpu.times);

function cpuUsage(): number | undefined {
  const now = cpus();
  if (now.length !== previousCpu.length) {
    previousCpu = now.map((cpu) => cpu.times);
    return undefined;
  }
  let idle = 0;
  let total = 0;
  for (let i = 0; i < now.length; i++) {
    const next = now[i]!.times;
    const prev = previousCpu[i]!;
    const idleDelta = next.idle - prev.idle;
    const totalDelta =
      next.user - prev.user + next.nice - prev.nice + next.sys - prev.sys + next.idle - prev.idle + next.irq - prev.irq;
    idle += idleDelta;
    total += totalDelta;
  }
  previousCpu = now.map((cpu) => cpu.times);
  if (total <= 0) return undefined;
  return Math.round((1 - idle / total) * 1000) / 10;
}

function disk(path: string): SystemStats["disks"][number] | null {
  try {
    const stats = statfsSync(path);
    const total = Number(stats.blocks) * Number(stats.bsize);
    const free = Number(stats.bavail) * Number(stats.bsize);
    const used = Math.max(0, total - free);
    return {
      path,
      totalBytes: total,
      usedBytes: used,
      freeBytes: free,
      usagePercent: total > 0 ? Math.round((used / total) * 1000) / 10 : 0,
    };
  } catch {
    return null;
  }
}

function appleGpus(): Promise<SystemStats["gpus"]> {
  if (platform() !== "darwin") return Promise.resolve([]);
  return new Promise((resolvePromise) => {
    const child = spawn("system_profiler", ["SPDisplaysDataType", "-json"], { stdio: ["ignore", "pipe", "ignore"] });
    let stdout = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 4000);
    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
    });
    const finish = (gpus: SystemStats["gpus"]) => {
      clearTimeout(timer);
      resolvePromise(gpus);
    };
    child.on("error", () => finish([]));
    child.on("close", () => {
      try {
        const parsed = JSON.parse(stdout) as { SPDisplaysDataType?: Array<Record<string, unknown>> };
        const gpus = (parsed.SPDisplaysDataType ?? []).map((gpu, index) => {
          const name = String(gpu.sppci_model || gpu._name || "Apple GPU");
          const vram = String(gpu.spdisplays_vram || gpu._spdisplays_vram || "");
          const match = vram.match(/(\d+)/);
          const memoryTotalMb = match ? Number(match[1]) * (vram.toLowerCase().includes("gb") ? 1024 : 1) : undefined;
          return { index, name, memoryTotalMb };
        });
        finish(gpus.filter((gpu) => gpu.name !== "Apple GPU" || gpu.memoryTotalMb));
      } catch {
        finish([]);
      }
    });
  });
}

function nvidia(): Promise<SystemStats["gpus"]> {
  return new Promise((resolvePromise) => {
    const child = spawn(
      "nvidia-smi",
      ["--query-gpu=index,name,temperature.gpu,utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    let stdout = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, 2000);
    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolvePromise([]);
    });
    child.on("close", () => {
      clearTimeout(timer);
      const gpus = stdout
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const [index, name, temp, util, used, total] = line.split(",").map((part) => part.trim());
          return {
            index: Number(index) || 0,
            name: name || "GPU",
            temperatureC: Number(temp) || undefined,
            utilizationPercent: Number(util) || undefined,
            memoryUsedMb: Number(used) || undefined,
            memoryTotalMb: Number(total) || undefined,
          };
        });
      resolvePromise(gpus);
    });
  });
}

function macAvailableBytes(): number | null {
  if (platform() !== "darwin") return null;
  try {
    const out = execFileSync("vm_stat", { encoding: "utf8", timeout: 2000 });
    const page = Number(out.match(/page size of (\d+)/)?.[1] || 16384);
    const pages = (label: string) => Number(out.match(new RegExp(`${label}:\\s+(\\d+)`))?.[1] || 0);
    const available = pages("Pages free") + pages("Pages inactive") + pages("Pages speculative") + pages("Pages purgeable");
    return available > 0 ? available * page : null;
  } catch {
    return null;
  }
}

export async function systemStats(modelsRoot: string): Promise<SystemStats> {
  const total = totalmem();
  const available = macAvailableBytes();
  const free = available ?? freemem();
  const used = total - free;
  const rootDisk = disk(platform() === "win32" ? "C:\\" : "/");
  const modelDisk = disk(modelsRoot);
  const disks = [rootDisk, modelDisk && modelDisk.path !== rootDisk?.path ? modelDisk : null].filter(
    (item): item is SystemStats["disks"][number] => !!item,
  );
  return {
    timestamp: new Date().toISOString(),
    hostname: hostname(),
    cpu: {
      model: cpus()[0]?.model,
      cores: cpus().length,
      usagePercent: cpuUsage(),
      loadAverage: loadavg(),
    },
    memory: {
      totalBytes: total,
      usedBytes: used,
      freeBytes: free,
      usagePercent: total > 0 ? Math.round((used / total) * 1000) / 10 : 0,
    },
    gpus: await (async () => {
      const nvidiaGpus = await nvidia();
      return nvidiaGpus.length ? nvidiaGpus : appleGpus();
    })(),
    disks,
  };
}

export function gpuMemoryGiB(stats: SystemStats): number {
  const mb = stats.gpus.reduce((sum, gpu) => sum + (gpu.memoryTotalMb ?? 0), 0);
  if (mb > 0) return Math.max(1, Math.floor((mb / 1024) * 0.92));
  return Math.max(1, Math.floor((stats.memory.totalBytes / 1024 ** 3) * 0.6));
}

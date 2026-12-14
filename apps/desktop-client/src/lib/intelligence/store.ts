import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { desktopDataFile } from "../data-root.js";

export type IntelligenceStore = {
  workstationToken: string;
  directUrl: string;
  preferredModelId: string;
};

function filePath(): string {
  return desktopDataFile("intelligence.json");
}

export async function loadIntelligenceStore(): Promise<IntelligenceStore> {
  try {
    const parsed = JSON.parse(await readFile(filePath(), "utf8")) as Partial<IntelligenceStore>;
    return {
      workstationToken: typeof parsed.workstationToken === "string" ? parsed.workstationToken : "",
      directUrl: typeof parsed.directUrl === "string" ? parsed.directUrl.replace(/\/$/, "") : "",
      preferredModelId: typeof parsed.preferredModelId === "string" ? parsed.preferredModelId : "",
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") throw err;
    return { workstationToken: "", directUrl: "", preferredModelId: "" };
  }
}

export async function saveIntelligenceStore(next: IntelligenceStore): Promise<IntelligenceStore> {
  const path = filePath();
  await mkdir(dirname(path), { recursive: true });
  const stored: IntelligenceStore = {
    workstationToken: next.workstationToken.trim(),
    directUrl: next.directUrl.trim().replace(/\/$/, ""),
    preferredModelId: next.preferredModelId.trim(),
  };
  await writeFile(path, `${JSON.stringify(stored, null, 2)}\n`, "utf8");
  return stored;
}

export async function ensureWorkstationToken(): Promise<IntelligenceStore> {
  const current = await loadIntelligenceStore();
  if (current.workstationToken) return current;
  return saveIntelligenceStore({
    ...current,
    workstationToken: randomBytes(24).toString("hex"),
  });
}

import { resolve } from "node:path";

/** Repo `data/` when developing. The menu-bar app sets `ALFRED_DATA_ROOT`. */
export function alfredDataRoot(): string {
  const fromEnv = process.env.ALFRED_DATA_ROOT?.trim();
  if (fromEnv) return resolve(fromEnv);
  return resolve(process.cwd(), "../../data");
}

export function desktopDataFile(name: string): string {
  return resolve(alfredDataRoot(), "desktop-client", name);
}

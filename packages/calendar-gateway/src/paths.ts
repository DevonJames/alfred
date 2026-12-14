import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Walk up from cwd to the monorepo root (package name "alfred"). */
export function resolveRepoRoot(start = process.cwd()): string {
  let dir = path.resolve(start);
  for (let i = 0; i < 8; i++) {
    const pkgPath = path.join(dir, "package.json");
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { name?: string };
        if (pkg.name === "alfred") return dir;
      } catch {
        /* continue */
      }
    }
    if (existsSync(path.join(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(start);
}

function dataRoot(): string {
  const fromEnv = process.env.ALFRED_DATA_ROOT?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  return path.join(resolveRepoRoot(), "data");
}

export function calendarPolicyPath(profileId?: string): string {
  const override = process.env.ALFRED_CALENDAR_POLICY_PATH?.trim();
  if (override) return path.resolve(override);
  const id = profileId ?? process.env.ALFRED_PROFILE_ID ?? "profile.default";
  return path.join(dataRoot(), "gateway", id, "calendar-access.json");
}

export function calendarHelperRoot(): string {
  const override = process.env.ALFRED_CALENDAR_HELPER?.trim();
  if (override) return path.resolve(override);
  const beside = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../native/CalendarHelper.app",
  );
  if (existsSync(beside)) return beside;
  return path.join(resolveRepoRoot(), "packages", "calendar-gateway", "native", "CalendarHelper.app");
}

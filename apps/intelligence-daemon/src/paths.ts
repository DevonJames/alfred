import { resolve, sep } from "node:path";

/** Keep model files inside the configured root. Rejects traversal. */
export function resolveInside(root: string, target: string): string | null {
  const base = resolve(root);
  const resolved = resolve(base, target);
  if (resolved !== base && !resolved.startsWith(base + sep)) return null;
  return resolved;
}

export function expandHome(value: string): string {
  if (value === "~") return process.env.HOME || value;
  if (value.startsWith("~/")) return resolve(process.env.HOME || "", value.slice(2));
  return value;
}

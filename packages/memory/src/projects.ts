import { AsyncLocalStorage } from "node:async_hooks";
import type { MemoryRevision } from "./oip-local/schemas.js";
import type { OipLocalMemoryProvider } from "./oip-local/provider.js";
import { SCHEMA_ORG } from "./oip-local/schema-org.js";

/** Membership value meaning every chat may retrieve the record. */
export const ALL_PROJECT_ID = "all";

export interface MemoryScope {
  /** Set when the chat belongs to one project. Personal facts and All records stay visible. */
  projectId?: string;
  /** Unscoped chats: global searches the whole store; none searches only All. */
  mode?: "global" | "none";
}

export function normalizeProjectIds(ids: Array<string | undefined | null> | undefined): string[] {
  const out: string[] = [];
  for (const raw of ids ?? []) {
    const id = String(raw ?? "").trim();
    if (!id || out.includes(id)) continue;
    out.push(id);
  }
  return out;
}

export function normalizeMemoryScope(input: unknown): MemoryScope | undefined {
  if (!input || typeof input !== "object") return undefined;
  const raw = input as { projectId?: unknown; mode?: unknown };
  const projectId = typeof raw.projectId === "string" ? raw.projectId.trim() : "";
  if (projectId === ALL_PROJECT_ID) return { mode: "global" };
  if (projectId) return { projectId };
  if (raw.mode === "none") return { mode: "none" };
  if (raw.mode === "global") return { mode: "global" };
  return undefined;
}

export function projectIdsOf(rev: MemoryRevision): string[] {
  const raw = (rev.alfred as { projectIds?: unknown } | undefined)?.projectIds;
  if (!Array.isArray(raw)) return [];
  return normalizeProjectIds(raw.map((id) => String(id)));
}

/** Facts about the user, as opposed to project source material. */
export function isPersonalRevision(rev: MemoryRevision): boolean {
  const alfred = (rev.alfred ?? {}) as { isSelf?: unknown; scope?: unknown };
  if (alfred.isSelf === true) return true;
  if (alfred.scope === "personal") return true;
  const source = rev.provenance?.sourceType;
  return source === "conversation_extraction" || source === "remember_memory";
}

/** Spread into `alfred` on ingest records. Empty ids stay searchable in Global only. */
export function projectMembership(projectIds: string[] | undefined): {
  scope: "project";
  projectIds: string[];
} {
  return { scope: "project", projectIds: normalizeProjectIds(projectIds) };
}

const projectContext = new AsyncLocalStorage<string[]>();

/** Tag every record created while `fn` runs, including nested helpers. */
export function runWithProjectIds<T>(
  projectIds: string[] | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const ids = normalizeProjectIds(projectIds);
  if (!ids.length) return fn();
  return projectContext.run(ids, fn);
}

export function ambientProjectMembership():
  | { scope: "project"; projectIds: string[] }
  | undefined {
  const ids = projectContext.getStore();
  if (!ids?.length) return undefined;
  return projectMembership(ids);
}

export async function listMemoryProjects(
  provider: OipLocalMemoryProvider,
): Promise<Array<{ id: string; name: string }>> {
  provider.sqlite.open();
  return provider.sqlite.listByEntityClass("project").map((row) => ({
    id: row.id,
    name: row.name?.trim() || row.id,
  }));
}

export async function createMemoryProject(
  provider: OipLocalMemoryProvider,
  name: string,
): Promise<{ id: string; name: string }> {
  const label = name.trim();
  if (!label) throw new Error("Project name is required");
  const existing = (await listMemoryProjects(provider)).find(
    (project) => project.name.toLowerCase() === label.toLowerCase(),
  );
  if (existing) return existing;
  const now = new Date().toISOString();
  const record = await provider.createRecord("Entity", {
    name: label,
    text: label,
    schemaType: SCHEMA_ORG.Collection,
    schema: { "@type": "Collection", name: label },
    alfred: {
      entityClass: "project",
      visibility: "private",
      confidence: 1,
    },
    learnedAt: now,
    provenance: {
      sourceType: "project",
      extractionMethod: "project_create",
      learnedAt: now,
    },
  });
  return { id: record.id, name: label };
}

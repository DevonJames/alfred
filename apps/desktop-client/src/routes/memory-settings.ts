import { Hono } from "hono";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createMemoryProject,
  embeddingSwitchWarning,
  listMemoryProjects,
  loadDocsSources,
  loadXSources,
  normalizeEmbeddingProvider,
  readEmbeddingChoice,
  setDocsSourceProjects,
  setXSourceProjects,
  sweepMissingEmbeddings,
  writeEmbeddingChoice,
  type EmbeddingProviderId,
} from "@alfred/memory";
import { activeProfileId, oipForProfile } from "../lib/oip-memory.js";
import {
  loadDesktopSettings,
  normalizeChatScope,
  saveDesktopSettings,
  type ChatMemoryScope,
} from "../lib/desktop-settings.js";

const uiDir = resolve(dirname(fileURLToPath(import.meta.url)), "../ui");

export const memorySettingsRouter = new Hono();

memorySettingsRouter.get("/", async (c) => {
  const html = await readFile(resolve(uiDir, "memory-settings.html"), "utf8");
  return c.html(html);
});

memorySettingsRouter.get("/state", async (c) => {
  const profileId = activeProfileId();
  const provider = oipForProfile(profileId);
  const [embeddingProvider, projects, docs, notes, settings] = await Promise.all([
    readEmbeddingChoice(provider.rootDir),
    listMemoryProjects(provider),
    loadDocsSources(profileId),
    loadXSources(profileId),
    loadDesktopSettings(),
  ]);
  return c.json({
    embeddingProvider,
    projects,
    chatMemoryScope: settings.chatMemoryScope ?? { mode: "global" },
    docs: docs.map((source) => ({
      id: source.id,
      label: source.label,
      projectIds: source.projectIds ?? [],
    })),
    notes: notes.map((source) => ({
      id: source.id,
      label: source.note,
      projectIds: source.projectIds ?? [],
    })),
  });
});

memorySettingsRouter.put("/embedding", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { provider?: unknown; confirm?: unknown };
  const next = normalizeEmbeddingProvider(body.provider);
  const provider = oipForProfile();
  const current = await readEmbeddingChoice(provider.rootDir);
  if (next !== current && body.confirm !== true) {
    return c.json(
      {
        error: "confirmation_required",
        message: embeddingSwitchWarning(current, next),
        from: current,
        to: next,
      },
      409,
    );
  }
  if (next !== current) {
    await writeEmbeddingChoice(provider.rootDir, next);
    void sweepMissingEmbeddings(provider).catch((err) => {
      console.warn("[memory] embedding sweep after provider switch failed:", err);
    });
  }
  return c.json({ embeddingProvider: next satisfies EmbeddingProviderId });
});

memorySettingsRouter.post("/projects", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { name?: unknown };
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) return c.json({ error: "Project name is required" }, 400);
  const project = await createMemoryProject(oipForProfile(), name);
  return c.json({ project });
});

memorySettingsRouter.put("/source", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    kind?: unknown;
    id?: unknown;
    projectIds?: unknown;
  };
  const id = typeof body.id === "string" ? body.id : "";
  const projectIds = Array.isArray(body.projectIds) ? body.projectIds.map(String) : [];
  const profileId = activeProfileId();
  if (body.kind === "docs") {
    const source = await setDocsSourceProjects(profileId, id, projectIds);
    if (!source) return c.json({ error: "Docs folder not found" }, 404);
    return c.json({ source });
  }
  if (body.kind === "notes") {
    const source = await setXSourceProjects(profileId, id, projectIds);
    if (!source) return c.json({ error: "Notes source not found" }, 404);
    return c.json({ source });
  }
  return c.json({ error: "kind must be docs or notes" }, 400);
});

memorySettingsRouter.put("/chat-scope", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { memoryScope?: unknown };
  const chatMemoryScope: ChatMemoryScope = normalizeChatScope(body.memoryScope ?? body);
  const current = await loadDesktopSettings();
  await saveDesktopSettings({ ...current, chatMemoryScope });
  return c.json({ chatMemoryScope });
});

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fuseRrf, RRF_K, RRF_RELATIONSHIP_WEIGHT } from "./retrieval-rrf.js";
import { embeddingSwitchWarning } from "./embeddings/choice.js";
import { mapPool } from "./pool.js";
import { createMemoryProject, normalizeMemoryScope, normalizeProjectIds } from "./projects.js";
import { FileVectorIndex } from "./oip-local/indexes/file-vector-index.js";
import { OipLocalMemoryProvider } from "./oip-local/provider.js";
import { SCHEMA_ORG } from "./oip-local/schema-org.js";

describe("fuseRrf", () => {
  it("sums reciprocal ranks and weights relationship hits above a lone lexical hit", () => {
    const scores = fuseRrf([
      { ids: ["worksAt"], weight: RRF_RELATIONSHIP_WEIGHT },
      { ids: ["chatty"] },
      { ids: ["neighbor"] },
    ]);
    expect(scores.get("worksAt")).toBeCloseTo(RRF_RELATIONSHIP_WEIGHT / (RRF_K + 1));
    expect(scores.get("worksAt")!).toBeGreaterThan(scores.get("chatty")!);
    expect(scores.get("chatty")).toBeCloseTo(1 / (RRF_K + 1));
  });

  it("rewards a record that appears on more than one list", () => {
    const scores = fuseRrf([{ ids: ["both"] }, { ids: ["both", "only-graph"] }]);
    expect(scores.get("both")!).toBeGreaterThan(scores.get("only-graph")!);
  });
});

describe("memory scope helpers", () => {
  it("keeps a project chat on that project and treats all as not a project id", () => {
    expect(normalizeMemoryScope({ projectId: "did:memory:project", mode: "none" })).toEqual({
      projectId: "did:memory:project",
    });
    expect(normalizeMemoryScope({ projectId: "all" })).toEqual({ mode: "global" });
    expect(normalizeMemoryScope({ mode: "none" })).toEqual({ mode: "none" });
    expect(normalizeProjectIds(["a", "a", " all ", ""])).toEqual(["a", "all"]);
  });
});

describe("embedding switch warning", () => {
  it("names both models and says stored vectors cannot be searched", () => {
    const message = embeddingSwitchWarning("openai", "xai");
    expect(message).toMatch(/OpenAI/);
    expect(message).toMatch(/xAI/);
    expect(message).toMatch(/stops search from using/);
    expect(message).toMatch(/graph/i);
  });
});

describe("project retrieval scope", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
    dirs.length = 0;
  });

  it("keeps a project chat on that project, All, and personal facts", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "alfred-scope-"));
    dirs.push(dir);
    const provider = new OipLocalMemoryProvider(dir);
    const project = await createMemoryProject(provider, "Alexandria");
    await provider.createRecord("Observation", {
      name: "timeline",
      text: "ship the Alexandria timeline",
      schemaType: SCHEMA_ORG.CreativeWork,
      schema: { "@type": "CreativeWork", name: "timeline", text: "ship the Alexandria timeline" },
      alfred: { scope: "project", projectIds: [project.id], visibility: "private" },
    });
    await provider.createRecord("Observation", {
      name: "handbook",
      text: "shared handbook for every chat",
      schemaType: SCHEMA_ORG.CreativeWork,
      schema: { "@type": "CreativeWork", name: "handbook", text: "shared handbook for every chat" },
      alfred: { scope: "project", projectIds: ["all"], visibility: "private" },
    });
    await provider.createRecord("Observation", {
      name: "employer",
      text: "Devon works at USPTO",
      schemaType: SCHEMA_ORG.CreativeWork,
      schema: { "@type": "CreativeWork", name: "employer", text: "Devon works at USPTO" },
      alfred: { scope: "personal", visibility: "private" },
      provenance: { sourceType: "conversation_extraction" },
    });
    await provider.createRecord("Observation", {
      name: "secret",
      text: "other project secret launch",
      schemaType: SCHEMA_ORG.CreativeWork,
      schema: { "@type": "CreativeWork", name: "secret", text: "other project secret launch" },
      alfred: { scope: "project", projectIds: ["did:memory:other"], visibility: "private" },
    });

    const scoped = await provider.retrieve({
      text: "timeline handbook USPTO secret",
      memoryScope: { projectId: project.id },
      limit: 10,
    });
    const blob = scoped.items.map((item) => item.content).join("\n");
    expect(blob).toMatch(/timeline/);
    expect(blob).toMatch(/handbook/);
    expect(blob).toMatch(/USPTO/);
    expect(blob).not.toMatch(/secret/);

    const none = await provider.retrieve({
      text: "timeline handbook USPTO secret",
      memoryScope: { mode: "none" },
      limit: 10,
    });
    const noneBlob = none.items.map((item) => item.content).join("\n");
    expect(noneBlob).toMatch(/handbook/);
    expect(noneBlob).not.toMatch(/timeline/);
    expect(noneBlob).not.toMatch(/USPTO/);
  });
});

describe("vector provider mismatch", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
    dirs.length = 0;
  });

  it("does not search a vector that was built by the other model", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "alfred-vec-"));
    dirs.push(dir);
    const index = new FileVectorIndex(dir);
    await index.upsertScoped({
      recordId: "did:memory:one",
      revision: "sha256:abc",
      text: "hello",
      embedding: [1, 0, 0],
      embeddingProvider: "openai",
    });
    expect(await index.search([1, 0, 0], 5, { provider: "xai" })).toEqual([]);
    const hits = await index.search([1, 0, 0], 5, { provider: "openai" });
    expect(hits[0]?.recordId).toBe("did:memory:one");
  });
});

describe("chunk analysis overlap", () => {
  it("starts the embedding before extraction finishes", async () => {
    let embedStarted = false;
    let extractSawEmbed = false;
    await mapPool([1], 1, async () => {
      const [extracted] = await Promise.all([
        (async () => {
          await new Promise((resolve) => setTimeout(resolve, 30));
          extractSawEmbed = embedStarted;
          return "facts";
        })(),
        (async () => {
          embedStarted = true;
          await new Promise((resolve) => setTimeout(resolve, 5));
          return [0.1];
        })(),
      ]);
      return extracted;
    });
    expect(extractSawEmbed).toBe(true);
  });
});

describe("mapPool", () => {
  it("runs several items at once and keeps order", async () => {
    let active = 0;
    let peak = 0;
    const out = await mapPool([1, 2, 3, 4], 2, async (n) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active -= 1;
      return n * 10;
    });
    expect(out).toEqual([10, 20, 30, 40]);
    expect(peak).toBe(2);
  });
});

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { emptyExtraction } from "./extract.js";
import { ingestDocsFolders } from "./ingest.js";
import { OipLocalMemoryProvider } from "../oip-local/provider.js";
import { renameDocsFolderLabel, rewriteCopiedFolderLabel } from "./rename.js";
import { addDocsSource, loadDocsSources } from "./sources.js";
import type { DocsExtractor } from "./extract.js";

describe("rewriteCopiedFolderLabel", () => {
  it("rewrites exact names and file-in-folder text", () => {
    expect(rewriteCopiedFolderLabel("Alfred docs", "Alfred docs", "Project docs")).toBe(
      "Project docs",
    );
    expect(rewriteCopiedFolderLabel("architecture.md in Alfred docs", "Alfred docs", "Project docs")).toBe(
      "architecture.md in Project docs",
    );
    expect(rewriteCopiedFolderLabel("QR claim", "Alfred docs", "Project docs")).toBeUndefined();
  });
});

describe("renameDocsFolderLabel", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    delete process.env.ALFRED_X_INGEST_DIR;
    delete process.env.ALFRED_MEMORY_OIP_PATH;
    for (const d of dirs) await rm(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  it("retitles the Collection hub and label copies on ingested records", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "alfred-docsrename-"));
    dirs.push(dir);
    process.env.ALFRED_X_INGEST_DIR = path.join(dir, "ingest");
    process.env.ALFRED_MEMORY_OIP_PATH = path.join(dir, "oip");

    const docs = path.join(dir, "docs");
    await mkdir(docs, { recursive: true });
    await writeFile(
      path.join(docs, "architecture.md"),
      `# Architecture

Alfred stores memories as OIP packages.

## LiveKit

Pairing uses a QR claim flow.
`,
    );

    const added = await addDocsSource("p", { path: docs, label: "Alfred docs" });
    const provider = new OipLocalMemoryProvider(path.join(dir, "oip"));
    const extractor: DocsExtractor = async (input) => {
      if (!/LiveKit/i.test(input.sectionTitle)) return emptyExtraction();
      return {
        ...emptyExtraction(),
        entities: [
          {
            tempId: "e1",
            name: "QR claim",
            entityClass: "Thing",
            summary: "Pairing uses QR",
            quote: "Pairing uses a QR claim flow.",
          },
          {
            tempId: "e2",
            name: "Alfred docs",
            entityClass: "Thing",
            summary: "Copied folder name",
            quote: "Alfred docs",
          },
        ],
        assertions: [
          {
            subjectTempId: "e1",
            predicate: "used for",
            object: "phone pairing",
            quote: "QR claim flow",
          },
        ],
      };
    };

    await ingestDocsFolders({
      profileId: "p",
      provider,
      extractor,
      now: new Date("2026-08-21T18:00:00.000Z"),
    });

    const result = await renameDocsFolderLabel({
      id: added.id,
      label: "Project docs",
      profileId: "p",
      provider,
    });
    expect(result.previousLabel).toBe("Alfred docs");
    expect(result.source.label).toBe("Project docs");
    expect(result.source.id).toBe(added.id);
    expect(result.updated).toBeGreaterThan(0);
    expect((await loadDocsSources("p"))[0]?.label).toBe("Project docs");

    const hub = await provider.resolveRef(result.hubDid!);
    expect(hub?.name).toBe("Project docs");
    expect(hub?.schema?.name).toBe("Project docs");
    expect(hub?.provenance?.folderLabel).toBe("Project docs");

    const fileHits = provider.sqlite.findByName("architecture.md", "Entity");
    const file = await provider.resolveRef(fileHits[0]!.id);
    expect(file?.text).toBe("architecture.md in Project docs");
    expect(file?.provenance?.folderLabel).toBe("Project docs");

    const sectionHits = provider.sqlite.findBySearchSubstring("OIP packages");
    const section = await provider.resolveRef(sectionHits[0]!.id);
    expect(section?.provenance?.folderLabel).toBe("Project docs");

    const claim = await provider.resolveRef(provider.sqlite.findByName("QR claim", "Entity")[0]!.id);
    expect(claim?.name).toBe("QR claim");
    expect(claim?.provenance?.folderLabel).toBe("Project docs");

    const copied = await provider.resolveRef(
      provider.sqlite.findByName("Project docs", "Entity").find((row) => row.id !== hub?.id)!.id,
    );
    expect(copied?.name).toBe("Project docs");
    expect(copied?.provenance?.folderLabel).toBe("Project docs");

    const retrieved = await provider.retrieve({
      text: "architecture documentation in the Project docs folder about LiveKit pairing",
      limit: 8,
    });
    expect(retrieved.items.some((i) => /folder=Project docs/.test(i.content))).toBe(true);
    expect(retrieved.items.some((i) => /folder=Alfred docs/.test(i.content))).toBe(false);
  });
});

import { readFile } from "node:fs/promises";
import path from "node:path";
import { hashBytes } from "../oip-local/hashing.js";
import { defaultOipMemoryRoot } from "../oip-local/paths.js";
import { OipLocalMemoryProvider } from "../oip-local/provider.js";
import { chunkMarkdown } from "./chunk.js";
import { defaultDocsExtractor, emptyExtraction, type DocsExtractor } from "./extract.js";
import { embedPassage } from "../embeddings/embed.js";
import { CHUNK_ANALYSIS_CONCURRENCY, mapPool } from "../pool.js";
import { normalizeProjectIds, projectIdsOf, projectMembership, runWithProjectIds } from "../projects.js";
import { loadDocsLedger, saveDocsLedger, upsertDocsLedgerEntry } from "./ledger.js";
import { upsertFolderEntity, writeDocsFileToOip } from "./oip-write.js";
import { findDocsSource, loadDocsSources } from "./sources.js";
import type { DocsIngestItemResult, DocsIngestRunResult, DocsLedgerEntry, DocsSource } from "./types.js";
import {
  docsFileKindFromPath,
  extractDocsFileText,
  mimeForDocsFileKind,
  readRtfdPackageBytes,
} from "./text.js";
import { isDirectory, walkMarkdownFiles } from "./walk.js";

export async function ingestDocsFolders(opts: {
  profileId?: string;
  path?: string;
  source?: string;
  dryRun?: boolean;
  extractor?: DocsExtractor;
  provider?: OipLocalMemoryProvider;
  now?: Date;
}): Promise<DocsIngestRunResult> {
  const profileId = opts.profileId ?? process.env.ALFRED_PROFILE_ID ?? "profile.default";
  const provider = opts.provider ?? new OipLocalMemoryProvider(defaultOipMemoryRoot(profileId));
  const extractor = opts.extractor ?? defaultDocsExtractor;
  const now = opts.now ?? new Date();
  const learnedAt = now.toISOString();

  let sources = await loadDocsSources(profileId);
  if (opts.path || opts.source) {
    const q = opts.path ?? opts.source ?? "";
    const found = findDocsSource(sources, q);
    sources = found ? [found] : [];
    if (!found && opts.path && (await isDirectory(path.resolve(opts.path)))) {
      sources = [
        {
          id: "adhoc",
          path: path.resolve(opts.path),
          label: path.basename(path.resolve(opts.path)),
        },
      ];
    }
  }

  const ledger = await loadDocsLedger(profileId);
  const processed: DocsIngestItemResult[] = [];
  const folderDids = new Map<string, string>();
  let vectorMeta: { provider: string; model: string } | null = null;

  for (const source of sources) {
    if (!(await isDirectory(source.path))) {
      processed.push({
        path: source.path,
        relPath: "",
        folderLabel: source.label,
        status: "failed",
        error: `not a directory: ${source.path}`,
      });
      continue;
    }

    let folderDid = folderDids.get(source.path);
    if (!folderDid && !opts.dryRun) {
      const existingFile = [...ledger.values()].find((e) => e.path.startsWith(`${source.path}/`));
      const folder = await upsertFolderEntity(provider, source, learnedAt, existingFile?.folderDid);
      folderDid = folder.id;
      folderDids.set(source.path, folderDid);
    } else if (!folderDid) {
      folderDid = [...ledger.values()].find((e) => e.path.startsWith(`${source.path}/`))?.folderDid;
    }

    const files = await walkMarkdownFiles(source.path);
    for (const file of files) {
      const bytes =
        docsFileKindFromPath(file.absPath) === "rtfd"
          ? await readRtfdPackageBytes(file.absPath)
          : await readFile(file.absPath);
      const contentHash = hashBytes(bytes);
      const prev = ledger.get(file.absPath);
      if (prev?.contentHash === contentHash && prev.fileDid) {
        if (!opts.dryRun && folderDid) {
          await ensureFolderMembership(provider, prev, folderDid);
          await syncProjectMembership(provider, prev, source.projectIds);
          upsertDocsLedgerEntry(ledger, { ...prev, lastIngestedAt: learnedAt });
        }
        processed.push({
          path: file.absPath,
          relPath: file.relPath,
          folderLabel: source.label,
          status: "skipped",
          contentHash,
          fileDid: prev.fileDid,
          sections: Object.keys(prev.sectionKeys).length,
        });
        continue;
      }

      let extractedText: Awaited<ReturnType<typeof extractDocsFileText>>;
      try {
        extractedText = await extractDocsFileText(bytes, file.relPath);
      } catch (err) {
        processed.push({
          path: file.absPath,
          relPath: file.relPath,
          folderLabel: source.label,
          status: "failed",
          contentHash,
          error: err instanceof Error ? err.message : String(err),
        });
        continue;
      }
      const text = extractedText.text;
      if (!text.trim()) {
        processed.push({
          path: file.absPath,
          relPath: file.relPath,
          folderLabel: source.label,
          status: "failed",
          contentHash,
          error: "file contained no extractable text",
        });
        continue;
      }
      const chunks = chunkMarkdown(text, file.relPath);
      if (opts.dryRun) {
        processed.push({
          path: file.absPath,
          relPath: file.relPath,
          folderLabel: source.label,
          status: "ingested",
          contentHash,
          sections: chunks.length,
        });
        continue;
      }

      try {
        const analyzed = await mapPool(chunks, CHUNK_ANALYSIS_CONCURRENCY, async (chunk) => {
          const [result, embedded] = await Promise.all([
            extractor({
              fileRelPath: file.relPath,
              folderLabel: source.label,
              sectionTitle: chunk.title,
              sectionText: chunk.text,
            }).catch(() => emptyExtraction()),
            opts.dryRun ? Promise.resolve(null) : embedPassage(provider.path, chunk.text),
          ]);
          return { chunk, result, embedded };
        });
        const written = await runWithProjectIds(source.projectIds, () =>
          writeDocsFileToOip({
            provider,
            source,
            absPath: file.absPath,
            relPath: file.relPath,
            bytes,
            text,
            mimeType: mimeForDocsFileKind(extractedText.kind),
            chunks,
            extracted: analyzed.map(({ chunk, result }) => ({ chunk, result })),
            learnedAt,
            previous: prev,
            folderDid: folderDid!,
            projectIds: source.projectIds,
          }),
        );
        for (const item of analyzed) {
          const recordId = written.sectionKeys[item.chunk.key];
          if (!recordId || !item.embedded) continue;
          await provider.fileVectors.upsertScoped({
            recordId,
            revision: contentHash,
            text: item.chunk.text,
            embedding: item.embedded.embedding,
            projectIds: normalizeProjectIds(source.projectIds),
            personal: false,
            embeddingProvider: item.embedded.provider,
          });
          vectorMeta = { provider: item.embedded.provider, model: item.embedded.model };
        }
        upsertDocsLedgerEntry(ledger, {
          path: file.absPath,
          relPath: file.relPath,
          contentHash,
          folderDid: written.folderDid,
          fileDid: written.fileDid,
          artifactDid: written.artifactDid,
          sectionKeys: written.sectionKeys,
          extractDids: written.extractDids,
          lastIngestedAt: learnedAt,
        });
        processed.push({
          path: file.absPath,
          relPath: file.relPath,
          folderLabel: source.label,
          status: "ingested",
          contentHash,
          fileDid: written.fileDid,
          sections: written.sections,
          extracted: written.extracted,
        });
      } catch (err) {
        processed.push({
          path: file.absPath,
          relPath: file.relPath,
          folderLabel: source.label,
          status: "failed",
          contentHash,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  if (!opts.dryRun) {
    await saveDocsLedger(profileId, ledger);
    if (vectorMeta) {
      await provider.fileVectors.writeStore({ provider: vectorMeta.provider, model: vectorMeta.model });
    }
  }

  return { processed, sources };
}

async function syncProjectMembership(
  provider: OipLocalMemoryProvider,
  previous: DocsLedgerEntry,
  projectIds: string[] | undefined,
): Promise<void> {
  const wanted = normalizeProjectIds(projectIds);
  const ids = [previous.fileDid, ...Object.values(previous.sectionKeys), ...previous.extractDids];
  for (const id of ids) {
    if (!id) continue;
    const rec = await provider.resolveRef(id);
    if (!rec) continue;
    const current = projectIdsOf(rec);
    if (current.length === wanted.length && current.every((item, i) => item === wanted[i])) continue;
    await provider.updateRecord(id, { alfred: projectMembership(wanted) });
  }
}

async function ensureFolderMembership(
  provider: OipLocalMemoryProvider,
  previous: DocsLedgerEntry,
  folderDid: string,
): Promise<void> {
  const ids = [previous.fileDid, ...Object.values(previous.sectionKeys), ...previous.extractDids];
  for (const id of ids) {
    if (!id) continue;
    const rec = await provider.resolveRef(id);
    if (!rec) continue;
    const current = rec.drefs?.isPartOf;
    const list = Array.isArray(current) ? current.map(String) : current ? [String(current)] : [];
    if (list.includes(folderDid)) continue;
    list.push(folderDid);
    await provider.updateRecord(
      id,
      { drefs: { isPartOf: list.length === 1 ? list[0] : list } },
      { reindex: true },
    );
  }
}

export function speechFromDocsRun(run: DocsIngestRunResult): string {
  const ok = run.processed.filter((p) => p.status === "ingested");
  const skipped = run.processed.filter((p) => p.status === "skipped");
  const failed = run.processed.filter((p) => p.status === "failed");
  if (!run.sources.length) {
    return "There are no documentation folders registered. Add one with ingest-docs-source add --path.";
  }
  if (!run.processed.length) {
    return `No .md, .txt, .rtf, .rtfd, .pdf, .docx, or .epub files found in ${run.sources.map((s) => s.label).join(", ")}.`;
  }
  const parts: string[] = [];
  if (ok.length === 1) {
    parts.push(`Ingested ${ok[0]!.relPath} from ${ok[0]!.folderLabel}.`);
  } else if (ok.length > 1) {
    parts.push(`Ingested ${ok.length} documentation files.`);
  }
  if (skipped.length) parts.push(`Skipped ${skipped.length} unchanged files.`);
  for (const f of failed) {
    parts.push(`${f.relPath || f.path} could not be ingested because of ${f.error ?? "an error"}.`);
  }
  return parts.join(" ") || "Docs ingest finished.";
}

import {
  defaultOipMemoryRoot,
  OIP_LOCAL_MEMORY_PROVIDER_ID,
  OipLocalMemoryProvider,
} from "./oip-local/index.js";
import { hashBytes } from "./oip-local/hashing.js";
import { SCHEMA_ORG } from "./oip-local/schema-org.js";
import { chunkMarkdown, type DocsChunk } from "./docs-ingest/chunk.js";
import {
  asString,
  defaultDocsExtractor,
  emptyExtraction,
  type DocsExtractor,
} from "./docs-ingest/extract.js";
import { ingestMimeFromFilename, pagesToMarkdown } from "./docs-ingest/text.js";
import { partOfRefs, upsertNamedCollection } from "./docs-ingest/oip-write.js";
import { embedPassage } from "./embeddings/embed.js";
import { CHUNK_ANALYSIS_CONCURRENCY, mapPool } from "./pool.js";
import { projectMembership } from "./projects.js";
import type { KnowledgeIngestResult } from "./knowledge-ingest.js";
import type { MemoryExtractionResult } from "./oip-local/extraction-contract.js";

export type DocumentIngestResult = KnowledgeIngestResult & {
  mode: "document";
  pages: number;
  sections: number;
};

export { pagesToMarkdown };

function documentProvenance(opts: {
  filename: string;
  contentHash: string;
  learnedAt: string;
  extractionMethod: string;
  folderLabel?: string;
}): Record<string, unknown> {
  return {
    sourceType: "document_upload",
    extractionMethod: opts.extractionMethod,
    originalFilename: opts.filename,
    relPath: opts.filename,
    contentHash: opts.contentHash,
    learnedAt: opts.learnedAt,
    ...(opts.folderLabel ? { folderLabel: opts.folderLabel } : {}),
  };
}

/**
 * Ingest a one-shot uploaded document (PDF) into OIP.
 * Stores the original bytes as an artifact, a DigitalDocument entity, and
 * verbatim page/section Observations. Does not patch USER.md or watch a folder.
 */
export async function ingestDocument(opts: {
  filename: string;
  bytes: Buffer;
  pages?: string[];
  text?: string;
  profileId?: string;
  providerId?: string;
  extractor?: DocsExtractor;
  /** Becomes a Collection hub; file, sections, and extracts connect via isPartOf. */
  label?: string;
  /** Project ids, including "all", that may retrieve this document. */
  projectIds?: string[];
}): Promise<DocumentIngestResult> {
  const profileId = opts.profileId ?? process.env.ALFRED_PROFILE_ID ?? "profile.default";
  const providerId =
    opts.providerId ?? process.env.ALFRED_MEMORY_PROVIDER_ID ?? OIP_LOCAL_MEMORY_PROVIDER_ID;
  if (providerId !== OIP_LOCAL_MEMORY_PROVIDER_ID && providerId !== "memory.oip-local") {
    throw new Error("Document ingest requires the local OIP memory provider");
  }

  const markdown = opts.pages?.length
    ? pagesToMarkdown(opts.pages)
    : (opts.text ?? "").replace(/\u0000/g, "").trim();
  if (!markdown) {
    throw new Error("Document contained no extractable text");
  }

  const pageCount = opts.pages?.length
    ? opts.pages.filter((p) => p.replace(/\u0000/g, "").trim()).length
    : (markdown.match(/^# Page \d+/gm) ?? []).length || 1;

  const chunks = chunkMarkdown(markdown, opts.filename);
  if (!chunks.length) {
    throw new Error("Document contained no extractable text");
  }

  const root = defaultOipMemoryRoot(profileId);
  const provider = new OipLocalMemoryProvider(root);
  const membership = projectMembership(opts.projectIds);
  const learnedAt = new Date().toISOString();
  const contentHash = hashBytes(opts.bytes);
  const extractor = opts.extractor ?? defaultDocsExtractor;
  const errors: string[] = [];
  const folderLabel = opts.label?.trim() || undefined;
  let collectionDid: string | undefined;
  if (folderLabel) {
    collectionDid = (
      await upsertNamedCollection(provider, {
        name: folderLabel,
        learnedAt,
        entityClass: "docs_folder",
        provenance: documentProvenance({
          filename: opts.filename,
          contentHash,
          learnedAt,
          extractionMethod: "label_hub",
          folderLabel,
        }),
        projectIds: opts.projectIds,
      })
    ).id;
  }

  const mimeType = ingestMimeFromFilename(opts.filename);
  const artifact = await provider.putArtifactBytes(opts.bytes, {
    mimeType,
    originalFilename: opts.filename,
    name: opts.filename,
    reindex: true,
  });

  const file = await provider.createRecord(
    "Entity",
    {
      name: opts.filename,
      text: opts.filename,
      schemaType: SCHEMA_ORG.DigitalDocument,
      schema: {
        "@type": "DigitalDocument",
        name: opts.filename,
        encodingFormat: mimeType,
      },
      alfred: { ...membership,  entityClass: "uploaded_document", visibility: "private" as const, confidence: 1 },
      learnedAt,
      contentHash,
      originalFilename: opts.filename,
      provenance: documentProvenance({
        filename: opts.filename,
        contentHash,
        learnedAt,
        extractionMethod: "document_upload",
        folderLabel,
      }),
      drefs: {
        sourceArtifact: artifact.id,
        ...(collectionDid ? { isPartOf: collectionDid } : {}),
      },
    },
    undefined,
    { reindex: true },
  );

  const extracted = await analyzeChunks({
    chunks,
    filename: opts.filename,
    folderLabel: folderLabel ?? "Uploaded document",
    extractor,
    errors,
    root,
  });

  const sectionKeys: Record<string, string> = {};
  for (const chunk of chunks) {
    const name = `${opts.filename}#${chunk.key}`;
    const rec = await provider.createRecord(
      "Observation",
      {
        name,
        text: chunk.text,
        schemaType: SCHEMA_ORG.CreativeWork,
        schema: { "@type": "CreativeWork", name: chunk.title, text: chunk.text },
        alfred: { ...membership,  visibility: "private" as const, confidence: 1, assertionType: "explicit" as const },
        learnedAt,
        provenance: documentProvenance({
          filename: opts.filename,
          contentHash,
          learnedAt,
          extractionMethod: "document_page_chunk",
          folderLabel,
        }),
        drefs: {
          isPartOf: partOfRefs(file.id, collectionDid) ?? file.id,
          sourceArtifact: artifact.id,
        },
      },
      undefined,
      { reindex: true },
    );
    sectionKeys[chunk.key] = rec.id;
    const embedded = extracted.find((item) => item.chunk.key === chunk.key)?.embedded;
    if (embedded) {
      await provider.fileVectors.upsertScoped({
        recordId: rec.id,
        revision: rec.revision,
        text: chunk.text,
        embedding: embedded.embedding,
        projectIds: membership.projectIds,
        personal: false,
        embeddingProvider: embedded.provider,
      });
    }
  }

  const created = {
    entities: collectionDid ? 2 : 1,
    episodes: 0,
    assertions: 0,
    observations: chunks.length,
    notes: 0,
  };

  const chunkByTitle = new Map(chunks.map((c) => [c.title, c]));
  for (const { chunk, result } of extracted) {
    const sectionDid = sectionKeys[chunk.key] ?? sectionKeys[chunkByTitle.get(chunk.title)?.key ?? ""];
    if (!sectionDid) continue;
    const tempToDid = new Map<string, string>();
    for (const ent of result.entities) {
      const name = asString(ent.name);
      if (!name) continue;
      const entityClass = asString(ent.entityClass) ?? "Thing";
      const quote = asString(ent.quote);
      const summary = asString(ent.summary);
      const rec = await provider.createRecord(
        "Entity",
        {
          name,
          text: [summary, quote ? `Quote: ${quote}` : ""].filter(Boolean).join("\n"),
          schemaType: SCHEMA_ORG.Thing,
          schema: { "@type": entityClass, name, description: summary },
          alfred: { ...membership, 
            entityClass,
            visibility: "private" as const,
            confidence: 0.7,
            assertionType: "inferred" as const,
          },
          learnedAt,
          provenance: documentProvenance({
            filename: opts.filename,
            contentHash,
            learnedAt,
            extractionMethod: "document_llm_extract",
            folderLabel,
          }),
          drefs: {
            isPartOf: partOfRefs(file.id, collectionDid) ?? file.id,
            derivedFrom: sectionDid,
            sourceArtifact: artifact.id,
          },
        },
        undefined,
        { reindex: true },
      );
      created.entities += 1;
      const tempId = asString(ent.tempId);
      if (tempId) tempToDid.set(tempId, rec.id);
    }

    for (const assertion of result.assertions) {
      const predicate = asString(assertion.predicate);
      if (!predicate) continue;
      const subjectDid =
        tempToDid.get(asString(assertion.subjectTempId) ?? "") ??
        asString(assertion.subject) ??
        sectionDid;
      const object = asString(assertion.object) ?? asString(assertion.quote) ?? "";
      await provider.createRecord(
        "Assertion",
        {
          name: predicate,
          text: object,
          predicate,
          subject: subjectDid,
          object,
          schemaType: SCHEMA_ORG.Thing,
          schema: { "@type": "Statement", name: predicate },
          alfred: { ...membership,  visibility: "private" as const, confidence: 0.65, assertionType: "inferred" as const },
          learnedAt,
          provenance: documentProvenance({
            filename: opts.filename,
            contentHash,
            learnedAt,
            extractionMethod: "document_llm_extract",
            folderLabel,
          }),
          drefs: {
            isPartOf: partOfRefs(file.id, collectionDid) ?? file.id,
            derivedFrom: sectionDid,
            subject: subjectDid,
            sourceArtifact: artifact.id,
          },
        },
        undefined,
        { reindex: true },
      );
      created.assertions += 1;
    }
  }

  if (provider.fileVectors.listIds().length) {
    const choice = extracted.find((item) => item.embedded)?.embedded;
    await provider.fileVectors.writeStore({
      provider: choice?.provider ?? "openai",
      model: choice?.model ?? "text-embedding-3-small",
    });
  }
  return {
    mode: "document",
    providerId: OIP_LOCAL_MEMORY_PROVIDER_ID,
    filename: opts.filename,
    userMdUpdated: false,
    userSections: [],
    artifactId: artifact.id,
    created,
    skippedSections: [],
    root,
    errors,
    pages: pageCount,
    sections: chunks.length,
    label: folderLabel,
  };
}

async function analyzeChunks(opts: {
  chunks: DocsChunk[];
  filename: string;
  folderLabel: string;
  extractor: DocsExtractor;
  errors: string[];
  root: string;
}): Promise<
  Array<{
    chunk: DocsChunk;
    result: MemoryExtractionResult;
    embedded: { embedding: number[]; provider: string; model: string } | null;
  }>
> {
  return mapPool(opts.chunks, CHUNK_ANALYSIS_CONCURRENCY, async (chunk) => {
    const [result, embedded] = await Promise.all([
      opts
        .extractor({
          fileRelPath: opts.filename,
          folderLabel: opts.folderLabel,
          sectionTitle: chunk.title,
          sectionText: chunk.text,
        })
        .catch((err: unknown) => {
          opts.errors.push(err instanceof Error ? err.message : String(err));
          return emptyExtraction();
        }),
      embedPassage(opts.root, chunk.text),
    ]);
    return { chunk, result, embedded };
  });
}

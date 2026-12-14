export {
  addDocsSource,
  findDocsSource,
  loadDocsSources,
  makeDocsSource,
  removeDocsSource,
  renameDocsSource,
  setDocsSourceProjects,
  saveDocsSources,
} from "./sources.js";
export { loadDocsLedger, saveDocsLedger, upsertDocsLedgerEntry } from "./ledger.js";
export { walkMarkdownFiles, isDirectory } from "./walk.js";
export {
  docsFileKindFromPath,
  docxXmlToText,
  extractDocxText,
  extractDocsFileText,
  extractEpubText,
  extractPdfPages,
  extractRtfdText,
  htmlToMarkdown,
  ingestMimeFromFilename,
  looksLikeRtf,
  mimeForDocsFileKind,
  pagesToMarkdown,
  readRtfdPackageBytes,
  rtfToPlainText,
  type DocsFileKind,
} from "./text.js";
export { chunkMarkdown, slugHeading, type DocsChunk } from "./chunk.js";
export {
  asString,
  defaultDocsExtractor,
  emptyExtraction,
  extractionPrompt,
  noopDocsExtractor,
  parseExtractionJson,
  type DocsExtractor,
} from "./extract.js";
export {
  partOfRefs,
  upsertFolderEntity,
  upsertNamedCollection,
  writeDocsFileToOip,
} from "./oip-write.js";
export { ingestDocsFolders, speechFromDocsRun } from "./ingest.js";
export {
  renameDocsFolderLabel,
  rewriteCopiedFolderLabel,
  type DocsFolderRenameResult,
} from "./rename.js";
export { looksLikeDocsIngest, parseDocsIngestIntent } from "./intent.js";
export { defaultDocsLedgerPath, defaultDocsSourcesPath } from "./paths.js";
export type {
  DocsExtractInput,
  DocsIngestIntent,
  DocsIngestItemResult,
  DocsIngestRunResult,
  DocsIngestStatus,
  DocsLedgerEntry,
  DocsSource,
  DocsSourcesFile,
} from "./types.js";

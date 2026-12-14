import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import {
  defaultOipMemoryRoot,
  extractDocxText,
  extractEpubText,
  ingestDocument,
  ingestKnowledgeDocument,
  ingestPhotos,
  mergeAlfredMemoryBundle,
  OIP_LOCAL_MEMORY_PROVIDER_ID,
  photoMimeFromFilename,
  readRtfdPackageBytes,
  type AlfredMemoryMergeReport,
  type KnowledgeIngestResult,
} from "@alfred/memory";
import {
  extractPdfText,
  extractPlainText,
  isDocumentFileKind,
  kindFromFilename,
  kindFromFilenameAndBytes,
} from "./text-extract.js";

export type IngestUploadMode = "knowledge" | "document" | "node-bundle" | "photo";

export type IngestFileResult =
  | (KnowledgeIngestResult & {
      kind: string;
      byteSize: number;
      textChars: number;
      merge?: undefined;
    })
  | {
      mode: "node-bundle";
      providerId: string;
      filename: string;
      kind: string;
      byteSize: number;
      textChars: number;
      userMdUpdated: false;
      userSections: string[];
      created: {
        entities: number;
        episodes: number;
        assertions: number;
        observations: number;
        notes: number;
      };
      skippedSections: string[];
      root: string;
      errors: string[];
      merge: AlfredMemoryMergeReport;
    };

export async function readLocalIngestFile(filePath: string): Promise<{ filename: string; bytes: Buffer }> {
  const resolved = path.resolve(filePath);
  const filename = path.basename(resolved);
  const info = await stat(resolved);
  if (info.isDirectory()) {
    if (kindFromFilename(filename) !== "rtfd") {
      throw new Error(
        "That folder is not an RTFD package. Watch it under Markdown folders instead.",
      );
    }
    return { filename, bytes: await readRtfdPackageBytes(resolved) };
  }
  if (!info.isFile()) {
    throw new Error(`Not a readable file: ${resolved}`);
  }
  return { filename, bytes: await readFile(resolved) };
}

export async function ingestLocalDiskFile(opts: {
  filePath: string;
  mode?: IngestUploadMode;
  profileId?: string;
  providerId?: string;
  label?: string;
}): Promise<IngestFileResult> {
  const { filename, bytes } = await readLocalIngestFile(opts.filePath);
  return ingestUploadedFile({
    filename,
    bytes,
    mode: opts.mode,
    profileId: opts.profileId,
    providerId: opts.providerId,
    label: opts.label,
  });
}

export async function ingestUploadedFile(opts: {
  filename: string;
  bytes: Buffer;
  mode?: IngestUploadMode;
  profileId?: string;
  providerId?: string;
  label?: string;
  projectIds?: string[];
}): Promise<IngestFileResult> {
  const mode = opts.mode ?? "knowledge";
  if (mode === "photo") {
    return ingestPhotoFile(opts);
  }
  if (mode === "node-bundle") {
    return ingestNodeBundleFile(opts);
  }
  const kind = kindFromFilenameAndBytes(opts.filename, opts.bytes);
  if (mode === "document" || kind === "pdf" || kind === "docx" || kind === "epub") {
    return ingestDocumentFile(opts);
  }
  return ingestTextFile(opts);
}

export async function ingestTextFile(opts: {
  filename: string;
  bytes: Buffer;
  profileId?: string;
  providerId?: string;
  label?: string;
  projectIds?: string[];
}): Promise<IngestFileResult> {
  const kind = kindFromFilenameAndBytes(opts.filename, opts.bytes);
  if (kind === "pdf" || kind === "docx" || kind === "epub") {
    throw new Error(`PDF, Word, and EPUB files require Document ingest mode: ${opts.filename}`);
  }
  if (kind === "image") {
    throw new Error(`Photos require Photo ingest mode: ${opts.filename}`);
  }
  if (kind === "unknown") {
    throw new Error(`Unsupported file type (use .txt, .md, .rtf, .rtfd, or .json): ${opts.filename}`);
  }

  let text: string;
  if (kind === "json") {
    text = opts.bytes.toString("utf8").replace(/^\uFEFF/, "");
  } else {
    text = extractPlainText(opts.bytes, opts.filename).text;
  }
  if (!text.trim()) {
    throw new Error("File contained no extractable text");
  }

  const result = await ingestKnowledgeDocument({
    filename: opts.filename,
    text,
    bytes: opts.bytes,
    profileId: opts.profileId,
    providerId:
      opts.providerId ?? process.env.ALFRED_MEMORY_PROVIDER_ID ?? OIP_LOCAL_MEMORY_PROVIDER_ID,
    label: opts.label,
    projectIds: opts.projectIds,
  });

  return {
    ...result,
    kind,
    byteSize: opts.bytes.byteLength,
    textChars: text.length,
  };
}

export async function ingestDocumentFile(opts: {
  filename: string;
  bytes: Buffer;
  profileId?: string;
  providerId?: string;
  label?: string;
  projectIds?: string[];
}): Promise<IngestFileResult> {
  const kind = kindFromFilenameAndBytes(opts.filename, opts.bytes);
  if (!isDocumentFileKind(kind)) {
    throw new Error(
      `Document mode accepts PDF, Word, EPUB, Markdown, text, and RTF files (.pdf, .docx, .epub, .md, .txt, .rtf): ${opts.filename}`,
    );
  }

  const extracted =
    kind === "pdf"
      ? await extractPdfText(opts.bytes)
      : kind === "docx"
        ? { text: extractDocxText(opts.bytes), pages: undefined as string[] | undefined }
        : kind === "epub"
          ? { text: extractEpubText(opts.bytes), pages: undefined as string[] | undefined }
          : { text: extractPlainText(opts.bytes, opts.filename).text, pages: undefined as string[] | undefined };
  const result = await ingestDocument({
    filename: opts.filename,
    bytes: opts.bytes,
    pages: extracted.pages,
    text: extracted.text,
    profileId: opts.profileId,
    providerId:
      opts.providerId ?? process.env.ALFRED_MEMORY_PROVIDER_ID ?? OIP_LOCAL_MEMORY_PROVIDER_ID,
    label: opts.label,
    projectIds: opts.projectIds,
  });

  return {
    ...result,
    kind,
    byteSize: opts.bytes.byteLength,
    textChars: extracted.text.length,
  };
}

export async function ingestPhotoFile(opts: {
  filename: string;
  bytes: Buffer;
  profileId?: string;
  providerId?: string;
  label?: string;
  projectIds?: string[];
}): Promise<IngestFileResult> {
  return ingestPhotoFiles({
    files: [{ filename: opts.filename, bytes: opts.bytes }],
    profileId: opts.profileId,
    providerId: opts.providerId,
    label: opts.label,
    projectIds: opts.projectIds,
  });
}

export async function ingestPhotoFiles(opts: {
  files: Array<{ filename: string; bytes: Buffer }>;
  profileId?: string;
  providerId?: string;
  label?: string;
  projectIds?: string[];
}): Promise<IngestFileResult> {
  if (!opts.files.length) {
    throw new Error("Photo mode requires at least one image");
  }
  for (const file of opts.files) {
    if (kindFromFilename(file.filename) !== "image") {
      throw new Error(
        `Photo mode accepts image files (.jpg, .png, .webp, .gif, .heic): ${file.filename}`,
      );
    }
  }

  const providerId =
    opts.providerId ?? process.env.ALFRED_MEMORY_PROVIDER_ID ?? OIP_LOCAL_MEMORY_PROVIDER_ID;
  const result = await ingestPhotos({
    files: opts.files.map((file) => ({
      filename: file.filename,
      bytes: file.bytes,
      mimeType: photoMimeFromFilename(file.filename),
    })),
    label: opts.label,
    projectIds: opts.projectIds,
    profileId: opts.profileId,
    providerId,
  });

  return {
    ...result,
    kind: "image",
    byteSize: opts.files.reduce((sum, file) => sum + file.bytes.byteLength, 0),
    textChars: result.textChars,
  };
}

export async function ingestNodeBundleFile(opts: {
  filename: string;
  bytes: Buffer;
  profileId?: string;
}): Promise<IngestFileResult> {
  const lower = opts.filename.toLowerCase();
  if (!lower.endsWith(".zip") && !lower.endsWith(".alfred-memory.zip")) {
    throw new Error(
      `Node bundle mode accepts an Alfred Memory File (.alfred-memory.zip): ${opts.filename}`,
    );
  }
  if (opts.bytes.byteLength < 4 || opts.bytes[0] !== 0x50 || opts.bytes[1] !== 0x4b) {
    throw new Error("File does not look like a zip archive (expected Alfred Memory File)");
  }

  const profileId = opts.profileId ?? process.env.ALFRED_PROFILE_ID ?? "profile.default";
  const localRoot = defaultOipMemoryRoot(profileId);
  const merge = await mergeAlfredMemoryBundle({
    localRoot,
    zipBytes: opts.bytes,
    rebuildIndexes: true,
  });

  return {
    mode: "node-bundle",
    providerId: OIP_LOCAL_MEMORY_PROVIDER_ID,
    filename: opts.filename,
    kind: "zip",
    byteSize: opts.bytes.byteLength,
    textChars: 0,
    userMdUpdated: false,
    userSections: [],
    created: {
      entities: 0,
      episodes: 0,
      assertions: 0,
      observations: 0,
      notes: merge.packagesAdded + merge.revisionsAdded,
    },
    skippedSections: [],
    root: merge.root,
    errors: merge.errors,
    merge,
  };
}

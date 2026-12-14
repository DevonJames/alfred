/**
 * Extract plain text from .txt / .md / .rtf uploads, or PDF page text.
 */

import {
  extractDocxText,
  extractPdfPages,
  extractRtfdText,
  isPhotoFilename,
  looksLikeRtf,
  rtfToPlainText,
} from "@alfred/memory";

export { rtfToPlainText };

export type IngestTextKind =
  | "txt"
  | "md"
  | "rtf"
  | "rtfd"
  | "json"
  | "pdf"
  | "docx"
  | "epub"
  | "image"
  | "unknown";

export function kindFromFilename(filename: string): IngestTextKind {
  const lower = filename.toLowerCase().replace(/\\/g, "/");
  // Safari wraps RTFD packages as note.rtfd.zip (and sometimes note.rtf.rtfd.zip).
  if (/\.rtfd(\.|\/|$)/i.test(lower)) return "rtfd";
  const ext = lower.split(".").pop() ?? "";
  if (ext === "txt" || ext === "text") return "txt";
  if (ext === "md" || ext === "markdown" || ext === "mdown") return "md";
  if (ext === "rtf") return "rtf";
  if (ext === "json") return "json";
  if (ext === "pdf") return "pdf";
  if (ext === "docx") return "docx";
  if (ext === "epub") return "epub";
  if (isPhotoFilename(filename)) return "image";
  return "unknown";
}

export function isDocumentFileKind(kind: IngestTextKind): boolean {
  return (
    kind === "pdf" ||
    kind === "docx" ||
    kind === "epub" ||
    kind === "md" ||
    kind === "txt" ||
    kind === "rtf" ||
    kind === "rtfd"
  );
}

export function kindFromFilenameAndBytes(filename: string, bytes: Buffer): IngestTextKind {
  const named = kindFromFilename(filename);
  if (named !== "unknown") return named;
  if (looksLikeRtf(bytes)) return "rtf";
  if (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    try {
      extractRtfdText(bytes);
      return "rtfd";
    } catch {
      /* zip without TXT.rtf */
    }
  }
  return "unknown";
}

export function mimeForKind(kind: IngestTextKind): string {
  switch (kind) {
    case "md":
      return "text/markdown";
    case "rtf":
    case "rtfd":
      return "application/rtf";
    case "txt":
      return "text/plain";
    case "json":
      return "application/json";
    case "pdf":
      return "application/pdf";
    case "docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case "epub":
      return "application/epub+zip";
    case "image":
      return "application/octet-stream";
    default:
      return "application/octet-stream";
  }
}

export function extractPlainText(bytes: Buffer, filename: string): { text: string; kind: IngestTextKind } {
  const kind = kindFromFilenameAndBytes(filename, bytes);
  if (kind === "pdf" || kind === "docx" || kind === "epub") {
    throw new Error(`PDF, Word, and EPUB files require Document ingest mode: ${filename}`);
  }
  if (kind === "image") {
    throw new Error(`Photos require Photo ingest mode: ${filename}`);
  }
  if (kind === "unknown") {
    throw new Error(`Unsupported file type (use .txt, .md, .rtf, .rtfd, or .json): ${filename}`);
  }
  if (kind === "rtfd") {
    return { text: extractRtfdText(bytes), kind };
  }
  const raw = bytes.toString("utf8");
  if (kind === "rtf") {
    return { text: rtfToPlainText(raw), kind };
  }
  // txt / md / json — keep as-is
  return { text: raw.replace(/^\uFEFF/, ""), kind };
}

export async function extractPdfText(bytes: Buffer): Promise<{
  text: string;
  pages: string[];
  pageCount: number;
  kind: "pdf";
}> {
  const extracted = await extractPdfPages(bytes);
  return { ...extracted, kind: "pdf" };
}

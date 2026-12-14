import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { unzipSync } from "fflate";

export type DocsFileKind = "md" | "txt" | "rtf" | "rtfd" | "pdf" | "docx" | "epub";

const KIND_BY_EXT: Record<string, DocsFileKind> = {
  ".md": "md",
  ".mdx": "md",
  ".markdown": "md",
  ".mdown": "md",
  ".txt": "txt",
  ".text": "txt",
  ".rtf": "rtf",
  ".rtfd": "rtfd",
  ".pdf": "pdf",
  ".docx": "docx",
  ".epub": "epub",
};

export function docsFileKindFromPath(filePath: string): DocsFileKind | undefined {
  const lower = filePath.toLowerCase().replace(/\\/g, "/");
  if (/\.rtfd(\.|\/|$)/i.test(lower)) return "rtfd";
  return KIND_BY_EXT[path.extname(filePath).toLowerCase()];
}

export function ingestMimeFromFilename(filename: string): string {
  const kind = docsFileKindFromPath(filename);
  if (kind) return mimeForDocsFileKind(kind);
  const ext = path.extname(filename).toLowerCase();
  if (ext === ".json") return "application/json";
  return "application/octet-stream";
}

export function mimeForDocsFileKind(kind: DocsFileKind): string {
  switch (kind) {
    case "md":
      return "text/markdown";
    case "rtf":
    case "rtfd":
      return "application/rtf";
    case "txt":
      return "text/plain";
    case "pdf":
      return "application/pdf";
    case "docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case "epub":
      return "application/epub+zip";
  }
}

/**
 * Lightweight RTF → plain text. Good enough for notes; not a full RTF engine.
 */
export function rtfToPlainText(rtf: string): string {
  let s = rtf.replace(/\r\n?/g, "\n");

  s = s.replace(/\{\\fonttbl[\s\S]*?\}/gi, "");
  s = s.replace(/\{\\colortbl[\s\S]*?\}/gi, "");
  s = s.replace(/\{\\stylesheet[\s\S]*?\}/gi, "");
  s = s.replace(/\{\\\*\\[^}]+\}/g, "");

  s = s.replace(/\\'([0-9a-fA-F]{2})/g, (_, hex: string) =>
    String.fromCharCode(parseInt(hex, 16)),
  );
  s = s.replace(/\\u(-?\d+)\??/g, (_, n: string) => {
    const code = Number(n);
    return code < 0 ? "" : String.fromCharCode(code);
  });

  s = s.replace(/\\par[d]?/gi, "\n");
  s = s.replace(/\\line\b/gi, "\n");
  s = s.replace(/\\tab\b/gi, "\t");

  s = s.replace(/\\[a-zA-Z]+-?\d* ?/g, "");
  s = s.replace(/[{}]/g, "");
  s = s.replace(/\\\\/g, "\\");

  return s
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function looksLikeRtf(bytes: Buffer): boolean {
  const head = bytes.subarray(0, 24).toString("latin1");
  return /\\rtf/i.test(head);
}

/** TXT.rtf (or any .rtf) from an Apple RTFD package directory. */
export async function readRtfdPackageBytes(packagePath: string): Promise<Buffer> {
  const info = await stat(packagePath);
  if (info.isFile()) return readFile(packagePath);
  const preferred = path.join(packagePath, "TXT.rtf");
  try {
    return await readFile(preferred);
  } catch {
    /* fall through */
  }
  const entries = await readdir(packagePath);
  const rtf = entries.find((name) => name.toLowerCase().endsWith(".rtf"));
  if (!rtf) throw new Error(`RTFD package has no TXT.rtf: ${packagePath}`);
  return readFile(path.join(packagePath, rtf));
}

/** Plain text from RTF bytes, or from a zipped .rtfd that contains TXT.rtf. */
export function extractRtfdText(bytes: Buffer): string {
  if (looksLikeRtf(bytes)) {
    return rtfToPlainText(bytes.toString("utf8").replace(/^\uFEFF/, ""));
  }
  if (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const files = unzipSync(new Uint8Array(bytes));
    const names = Object.keys(files);
    const txt =
      names.find((name) => /(^|\/)TXT\.rtf$/i.test(name.replace(/\\/g, "/"))) ??
      names.find((name) => name.toLowerCase().replace(/\\/g, "/").endsWith(".rtf"));
    if (!txt) throw new Error("RTFD archive contained no RTF");
    return rtfToPlainText(new TextDecoder("utf-8").decode(files[txt]));
  }
  throw new Error(
    "Could not read this RTFD. Watch the folder that contains the .rtfd package, or zip it and upload the zip.",
  );
}

export function pagesToMarkdown(pages: string[]): string {
  return pages
    .map((page, i) => {
      const body = page.replace(/\u0000/g, "").trim();
      return body ? `# Page ${i + 1}\n\n${body}` : "";
    })
    .filter(Boolean)
    .join("\n\n");
}

export async function extractPdfPages(bytes: Buffer): Promise<{
  text: string;
  pages: string[];
  pageCount: number;
}> {
  let extractText: typeof import("unpdf").extractText;
  let getDocumentProxy: typeof import("unpdf").getDocumentProxy;
  try {
    ({ extractText, getDocumentProxy } = await import("unpdf"));
  } catch {
    throw new Error("PDF extraction is unavailable (unpdf failed to load)");
  }

  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(bytes));
  } catch {
    throw new Error("Could not read this PDF. The file may be damaged or password-protected.");
  }

  const { totalPages, text } = await extractText(pdf, { mergePages: false });
  const pages = (Array.isArray(text) ? text : [text]).map((page) =>
    page.replace(/\u0000/g, "").trim(),
  );
  if (!pages.some(Boolean)) {
    throw new Error("PDF contained no extractable text (it may be scanned images only)");
  }
  return { text: pagesToMarkdown(pages), pages, pageCount: totalPages };
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");
}

/** Pull visible paragraph text out of WordprocessingML. */
export function docxXmlToText(xml: string): string {
  const lines: string[] = [];
  for (const part of xml.split(/<w:p[\s>]/).slice(1)) {
    const end = part.indexOf("</w:p>");
    const body = end >= 0 ? part.slice(0, end) : part;
    const bits: string[] = [];
    const re = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(body))) {
      if (match[0].startsWith("<w:tab")) bits.push("\t");
      else if (match[0].startsWith("<w:br")) bits.push("\n");
      else bits.push(decodeXml(match[1] ?? ""));
    }
    const line = bits.join("").replace(/[ \t]+\n/g, "\n").trim();
    if (line) lines.push(line);
  }
  return lines.join("\n\n").trim();
}

/** Read a .docx (Office Open XML) and return its paragraph text. */
export function extractDocxText(bytes: Buffer): string {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(new Uint8Array(bytes));
  } catch {
    throw new Error("Could not read this Word file. It may be damaged.");
  }
  const xmlBytes = files["word/document.xml"];
  if (!xmlBytes) throw new Error("This Word file has no document text.");
  const text = docxXmlToText(new TextDecoder().decode(xmlBytes));
  if (!text) throw new Error("Word file contained no extractable text");
  return text;
}

function xmlAttr(attrs: string, name: string): string {
  const dq = attrs.match(new RegExp(`${name}\\s*=\\s*"([^"]*)"`, "i"));
  if (dq?.[1]) return dq[1];
  const sq = attrs.match(new RegExp(`${name}\\s*=\\s*'([^']*)'`, "i"));
  return sq?.[1] ?? "";
}

function zipLookup(files: Record<string, Uint8Array>, zipPath: string): Uint8Array | undefined {
  const norm = zipPath.replace(/\\/g, "/").replace(/^\.\//, "");
  if (files[norm]) return files[norm];
  const lower = norm.toLowerCase();
  const hit = Object.keys(files).find((key) => key.replace(/\\/g, "/").toLowerCase() === lower);
  return hit ? files[hit] : undefined;
}

function zipDecode(files: Record<string, Uint8Array>, zipPath: string): string {
  const bytes = zipLookup(files, zipPath);
  if (!bytes) return "";
  return new TextDecoder("utf-8").decode(bytes);
}

function resolveZipHref(baseDir: string, href: string): string {
  let raw = href.trim().split("#")[0] ?? "";
  try {
    raw = decodeURIComponent(raw);
  } catch {
    /* keep encoded */
  }
  raw = raw.replace(/\\/g, "/");
  const joined = baseDir ? `${baseDir.replace(/\/?$/, "/")}${raw}` : raw;
  const parts: string[] = [];
  for (const part of joined.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

function stripHtmlTags(html: string): string {
  return decodeXml(
    html
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

/** Convert EPUB XHTML into markdown so heading chunks stay intact. */
export function htmlToMarkdown(html: string): string {
  let s = html.replace(/\r\n?/g, "\n");
  s = s.replace(/<!--[\s\S]*?-->/g, "");
  s = s.replace(/<script\b[\s\S]*?<\/script>/gi, "");
  s = s.replace(/<style\b[\s\S]*?<\/style>/gi, "");
  s = s.replace(/<svg\b[\s\S]*?<\/svg>/gi, "");
  s = s.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level: string, inner: string) => {
    const title = stripHtmlTags(inner);
    return title ? `\n\n${"#".repeat(Number(level))} ${title}\n\n` : "\n\n";
  });
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<\/(?:p|div|blockquote|section|article|tr)>/gi, "\n\n");
  s = s.replace(/<li\b[^>]*>/gi, "- ");
  s = s.replace(/<\/li>/gi, "\n");
  s = s.replace(/<[^>]+>/g, "");
  s = decodeXml(s).replace(/\u00a0/g, " ");
  return s
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function isEpubHtmlItem(href: string, mediaType: string): boolean {
  if (/ncx$/i.test(mediaType) || /\.ncx$/i.test(href)) return false;
  if (/xhtml|html/i.test(mediaType)) return true;
  return /\.x?html?$/i.test(href);
}

function chapterTitleFromHref(href: string): string {
  const stem = (href.split("/").pop() ?? href).replace(/\.[^.]+$/, "");
  const cleaned = stem.replace(/[-_]+/g, " ").trim();
  return cleaned || "Chapter";
}

/** Read an EPUB (OEBPS zip) and return spine HTML as markdown chapters. */
export function extractEpubText(bytes: Buffer): string {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(new Uint8Array(bytes));
  } catch {
    throw new Error("Could not read this EPUB. It may be damaged.");
  }

  const container = zipDecode(files, "META-INF/container.xml");
  if (!container) throw new Error("This EPUB has no container.xml.");
  const rootMatch = container.match(/full-path\s*=\s*"([^"]+)"/i);
  const opfPath = (rootMatch?.[1] ?? "").replace(/\\/g, "/");
  if (!opfPath) throw new Error("This EPUB does not point at a package file.");
  const opf = zipDecode(files, opfPath);
  if (!opf) throw new Error("This EPUB package file is missing.");
  const opfDir = opfPath.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/")) : "";

  const manifest = new Map<string, { href: string; type: string }>();
  const itemRe = /<item\b([^>]*)\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemRe.exec(opf))) {
    const attrs = match[1] ?? "";
    const id = xmlAttr(attrs, "id");
    const href = xmlAttr(attrs, "href");
    if (!id || !href) continue;
    manifest.set(id, { href, type: xmlAttr(attrs, "media-type") });
  }

  const spine: string[] = [];
  const refRe = /<itemref\b([^>]*)\/?>/gi;
  while ((match = refRe.exec(opf))) {
    const idref = xmlAttr(match[1] ?? "", "idref");
    if (idref) spine.push(idref);
  }

  const chapters: string[] = [];
  const seen = new Set<string>();
  const addChapter = (href: string, html: string) => {
    let text = htmlToMarkdown(html);
    if (!text) return;
    if (!/^#\s/m.test(text)) text = `# ${chapterTitleFromHref(href)}\n\n${text}`;
    chapters.push(text);
  };

  for (const id of spine) {
    const item = manifest.get(id);
    if (!item || !isEpubHtmlItem(item.href, item.type)) continue;
    const href = resolveZipHref(opfDir, item.href);
    if (seen.has(href)) continue;
    seen.add(href);
    const html = zipDecode(files, href);
    if (html) addChapter(href, html);
  }

  if (!chapters.length) {
    for (const [key, fileBytes] of Object.entries(files)) {
      const path = key.replace(/\\/g, "/");
      if (!isEpubHtmlItem(path, "")) continue;
      if (seen.has(path)) continue;
      addChapter(path, new TextDecoder("utf-8").decode(fileBytes));
    }
  }

  const text = chapters.join("\n\n").trim();
  if (!text) throw new Error("EPUB contained no extractable text");
  return text;
}

export async function extractDocsFileText(
  bytes: Buffer,
  filePath: string,
): Promise<{ text: string; kind: DocsFileKind }> {
  const kind = docsFileKindFromPath(filePath);
  if (!kind) {
    throw new Error(`Unsupported docs-folder file type: ${filePath}`);
  }
  if (kind === "pdf") {
    const extracted = await extractPdfPages(bytes);
    return { text: extracted.text, kind };
  }
  if (kind === "docx") {
    return { text: extractDocxText(bytes), kind };
  }
  if (kind === "epub") {
    return { text: extractEpubText(bytes), kind };
  }
  if (kind === "rtfd") {
    return { text: extractRtfdText(bytes), kind };
  }
  const raw = bytes.toString("utf8").replace(/^\uFEFF/, "");
  if (kind === "rtf") {
    return { text: rtfToPlainText(raw), kind };
  }
  return { text: raw, kind };
}

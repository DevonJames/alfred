/** Client-side export of an Alfred reply as Markdown, RTF, or a minimal DocX. */

export type ReplyExportFormat = "md" | "rtf" | "docx";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function u16(value: number): Uint8Array {
  const out = new Uint8Array(2);
  out[0] = value & 0xff;
  out[1] = (value >>> 8) & 0xff;
  return out;
}

function u32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  out[0] = value & 0xff;
  out[1] = (value >>> 8) & 0xff;
  out[2] = (value >>> 16) & 0xff;
  out[3] = (value >>> 24) & 0xff;
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function zipStore(files: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  const encoder = new TextEncoder();

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const crc = crc32(file.data);
    const local = concat([
      encoder.encode("PK\u0003\u0004"),
      u16(20),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(crc),
      u32(file.data.length),
      u32(file.data.length),
      u16(nameBytes.length),
      u16(0),
      nameBytes,
      file.data,
    ]);
    const central = concat([
      encoder.encode("PK\u0001\u0002"),
      u16(20),
      u16(20),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(crc),
      u32(file.data.length),
      u32(file.data.length),
      u16(nameBytes.length),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(0),
      u32(offset),
      nameBytes,
    ]);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }

  const centralDir = concat(centrals);
  const eocd = concat([
    encoder.encode("PK\u0005\u0006"),
    u16(0),
    u16(0),
    u16(files.length),
    u16(files.length),
    u32(centralDir.length),
    u32(offset),
    u16(0),
  ]);
  return concat([...locals, centralDir, eocd]);
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeRtf(text: string): string {
  let out = "";
  for (const ch of text) {
    if (ch === "\\" || ch === "{" || ch === "}") {
      out += `\\${ch}`;
      continue;
    }
    if (ch === "\n") {
      out += "\\par\n";
      continue;
    }
    if (ch === "\r") continue;
    const code = ch.codePointAt(0) ?? 0;
    if (code < 128) {
      out += ch;
    } else if (code <= 32767) {
      out += `\\u${code}?`;
    } else {
      out += `\\u${code - 65536}?`;
    }
  }
  return out;
}

function applyInlineRtf(text: string): string {
  const withMarks = text
    .replace(/\*\*([^*]+)\*\*/g, "\u0001$1\u0002")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1\u0003$2\u0004");
  return escapeRtf(withMarks)
    .replace(/\u0001/g, "\\b ")
    .replace(/\u0002/g, "\\b0 ")
    .replace(/\u0003/g, "\\i ")
    .replace(/\u0004/g, "\\i0 ");
}

/** File stem from the first line of a reply. */
export function replyFilename(text: string, ext: ReplyExportFormat): string {
  const first =
    text
      .trim()
      .split(/\n/)[0]
      ?.replace(/[#*_`>[\]]/g, "")
      .trim()
      .slice(0, 48) || "alfred-reply";
  const slug =
    first
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "alfred-reply";
  return `${slug}.${ext === "md" ? "md" : ext}`;
}

export function replyMarkdown(text: string): string {
  return text.replace(/\n$/, "") + "\n";
}

export function replyRtf(text: string): string {
  const body = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => {
      const heading = line.match(/^(#{1,6})\s+(.*)$/);
      if (heading) return `\\b ${applyInlineRtf(heading[2] ?? "")}\\b0`;
      const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
      if (bullet) return `\\bullet  ${applyInlineRtf(bullet[1] ?? "")}`;
      return applyInlineRtf(line);
    })
    .join("\\par\n");
  return `{\\rtf1\\ansi\\deff0\\uc1\n{\\fonttbl{\\f0 Times New Roman;}}\n\\f0\\fs24\n${body}\n}\n`;
}

function docxParagraphs(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const paragraphs: string[] = [];
  for (const line of lines) {
    if (!line.trim()) {
      paragraphs.push("<w:p/>");
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
    const raw = heading?.[2] ?? bullet?.[1] ?? line;
    const runs = raw.split(/(\*\*[^*]+\*\*)/g).map((part) => {
      const bold = part.startsWith("**") && part.endsWith("**") && part.length >= 4;
      const inner = escapeXml(bold ? part.slice(2, -2) : part);
      if (!inner) return "";
      if (bold) {
        return `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${inner}</w:t></w:r>`;
      }
      return `<w:r><w:t xml:space="preserve">${inner}</w:t></w:r>`;
    });
    const prefix = bullet ? `<w:r><w:t xml:space="preserve">• </w:t></w:r>` : "";
    const size = heading ? `<w:rPr><w:b/><w:sz w:val="${48 - (heading[1]!.length - 1) * 4}"/></w:rPr>` : "";
    paragraphs.push(
      heading
        ? `<w:p><w:pPr>${size}</w:pPr>${runs.join("")}</w:p>`
        : `<w:p>${prefix}${runs.join("")}</w:p>`,
    );
  }
  return paragraphs.join("");
}

export function replyDocx(text: string): Uint8Array {
  const encoder = new TextEncoder();
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${docxParagraphs(text)}<w:sectPr/></w:body>
</w:document>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`;
  return zipStore([
    { name: "[Content_Types].xml", data: encoder.encode(contentTypes) },
    { name: "_rels/.rels", data: encoder.encode(rels) },
    { name: "word/document.xml", data: encoder.encode(document) },
    { name: "word/_rels/document.xml.rels", data: encoder.encode(docRels) },
  ]);
}

export function downloadReply(text: string, format: ReplyExportFormat): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  const filename = replyFilename(trimmed, format);
  let blob: Blob;
  if (format === "md") {
    blob = new Blob([replyMarkdown(trimmed)], { type: "text/markdown;charset=utf-8" });
  } else if (format === "rtf") {
    blob = new Blob([replyRtf(trimmed)], { type: "application/rtf;charset=utf-8" });
  } else {
    const bytes = replyDocx(trimmed);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    blob = new Blob([copy.buffer], {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function createReplyDownloadSelect(text: string): HTMLSelectElement {
  const select = document.createElement("select");
  select.className = "bubble-download";
  select.setAttribute("aria-label", "Download reply");
  select.innerHTML = `
    <option value="" selected disabled>Download</option>
    <option value="md">Markdown</option>
    <option value="rtf">RTF</option>
    <option value="docx">DocX</option>
  `.trim();
  select.addEventListener("change", () => {
    const format = select.value;
    if (format === "md" || format === "rtf" || format === "docx") {
      downloadReply(text, format);
    }
    select.selectedIndex = 0;
  });
  select.addEventListener("click", (event) => event.stopPropagation());
  return select;
}

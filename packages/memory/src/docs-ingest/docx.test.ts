import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { docxXmlToText, extractDocxText } from "./text.js";

describe("docx text", () => {
  it("reads paragraphs and escapes", () => {
    const xml = `<?xml version="1.0"?>
      <w:document><w:body>
        <w:p><w:r><w:t>Hello &amp; welcome</w:t></w:r></w:p>
        <w:p><w:r><w:t>Second line</w:t></w:r></w:p>
      </w:body></w:document>`;
    expect(docxXmlToText(xml)).toBe("Hello & welcome\n\nSecond line");
  });

  it("unzips a minimal docx", () => {
    const xml = `<w:document><w:body><w:p><w:r><w:t>From Word</w:t></w:r></w:p></w:body></w:document>`;
    const packed = zipSync({
      "word/document.xml": new TextEncoder().encode(xml),
    });
    expect(extractDocxText(Buffer.from(packed))).toBe("From Word");
  });
});

import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { extractEpubText, htmlToMarkdown } from "./text.js";

function packEpub(files: Record<string, string>): Buffer {
  const encoded: Record<string, Uint8Array> = {};
  for (const [key, value] of Object.entries(files)) {
    encoded[key] = new TextEncoder().encode(value);
  }
  return Buffer.from(zipSync(encoded));
}

const CONTAINER = `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

const OPF = `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="BookId" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Test Book</dc:title>
    <dc:identifier id="BookId">id</dc:identifier>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="Text/ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`;

describe("epub text", () => {
  it("turns xhtml headings and paragraphs into markdown", () => {
    const html = `<html><body>
      <h1>Chapter One</h1>
      <p>Hello &amp; welcome</p>
      <p>Second line</p>
    </body></html>`;
    expect(htmlToMarkdown(html)).toBe("# Chapter One\n\nHello & welcome\n\nSecond line");
  });

  it("reads spine chapters in order from a minimal epub", () => {
    const packed = packEpub({
      "META-INF/container.xml": CONTAINER,
      "OEBPS/content.opf": OPF,
      "OEBPS/ch1.xhtml": `<html xmlns="http://www.w3.org/1999/xhtml"><body>
        <h1>The River</h1>
        <p>The river was wide.</p>
      </body></html>`,
      "OEBPS/Text/ch2.xhtml": `<html xmlns="http://www.w3.org/1999/xhtml"><body>
        <h2>The Crossing</h2>
        <p>They waited until dusk.</p>
      </body></html>`,
      "OEBPS/toc.ncx": "<ncx></ncx>",
    });
    const text = extractEpubText(packed);
    expect(text).toContain("# The River");
    expect(text).toContain("The river was wide.");
    expect(text).toContain("## The Crossing");
    expect(text).toContain("They waited until dusk.");
    expect(text.indexOf("The River")).toBeLessThan(text.indexOf("The Crossing"));
  });

  it("titles a chapter from the filename when there is no heading", () => {
    const packed = packEpub({
      "META-INF/container.xml": CONTAINER,
      "OEBPS/content.opf": OPF.replace("Text/ch2.xhtml", "ch2.xhtml"),
      "OEBPS/ch1.xhtml": `<html><body><p>Only a paragraph.</p></body></html>`,
      "OEBPS/ch2.xhtml": `<html><body><p>Later.</p></body></html>`,
    });
    const text = extractEpubText(packed);
    expect(text).toContain("# ch1");
    expect(text).toContain("Only a paragraph.");
  });
});

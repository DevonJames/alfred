import { describe, expect, it } from "vitest";
import { replyDocx, replyFilename, replyMarkdown, replyRtf } from "./export-reply.js";

describe("reply export", () => {
  const sample = "### Notes\nFocus on a **small pilot**.\n- Ship it";

  it("keeps markdown source", () => {
    expect(replyMarkdown(sample)).toBe(`${sample}\n`);
    expect(replyFilename("Hello, world!", "md")).toBe("hello-world.md");
  });

  it("emits RTF with bold and a heading", () => {
    const rtf = replyRtf(sample);
    expect(rtf.startsWith("{\\rtf1")).toBe(true);
    expect(rtf).toContain("\\b Notes\\b0");
    expect(rtf).toContain("\\b small pilot\\b0");
  });

  it("builds a zip-backed DocX", () => {
    const bytes = replyDocx(sample);
    const ascii = new TextDecoder().decode(bytes.slice(0, 4));
    expect(ascii).toBe("PK\u0003\u0004");
    const body = new TextDecoder().decode(bytes);
    expect(body).toContain("word/document.xml");
    expect(body).toContain("small pilot");
    expect(body).toContain("w:document");
  });
});

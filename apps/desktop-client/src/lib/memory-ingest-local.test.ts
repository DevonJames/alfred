import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { extractRtfdText } from "@alfred/memory";
import { readLocalIngestFile } from "./memory-ingest.js";

describe("readLocalIngestFile", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    for (const d of dirs) await rm(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  it("reads TXT.rtf from an RTFD package directory", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "alfred-local-rtfd-"));
    dirs.push(dir);
    const pack = path.join(dir, "Non-Violent-Communication.rtfd");
    await mkdir(pack);
    await writeFile(path.join(pack, "TXT.rtf"), "{\\rtf1\\ansi Empathy is a practice.\\par}");
    await writeFile(path.join(pack, "image.png"), "not text");
    const { filename, bytes } = await readLocalIngestFile(pack);
    expect(filename).toBe("Non-Violent-Communication.rtfd");
    expect(extractRtfdText(bytes)).toMatch(/Empathy is a practice/);
  });
});

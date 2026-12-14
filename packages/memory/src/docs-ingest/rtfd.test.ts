import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { extractRtfdText, readRtfdPackageBytes } from "./text.js";

describe("rtfd text", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    for (const d of dirs) await rm(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  it("reads TXT.rtf from an RTFD package directory", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "alfred-rtfd-"));
    dirs.push(dir);
    const pack = path.join(dir, "note.rtfd");
    await mkdir(pack);
    await writeFile(path.join(pack, "TXT.rtf"), "{\\rtf1\\ansi Hello from a package.\\par}");
    await writeFile(path.join(pack, "image.png"), "not text");
    const bytes = await readRtfdPackageBytes(pack);
    expect(extractRtfdText(bytes)).toMatch(/Hello from a package/);
    expect(extractRtfdText(bytes)).not.toMatch(/rtf1/);
  });

  it("reads a zipped RTFD that contains TXT.rtf", () => {
    const packed = Buffer.from(
      zipSync({
        "note.rtfd/TXT.rtf": new TextEncoder().encode("{\\rtf1\\ansi Zipped package.\\par}"),
      }),
    );
    expect(extractRtfdText(packed)).toMatch(/Zipped package/);
  });

  it("reads a Safari-wrapped RTFD zip with TXT.rtf at the archive root", () => {
    const packed = Buffer.from(
      zipSync({
        "TXT.rtf": new TextEncoder().encode("{\\rtf1\\ansi Safari wrapped this.\\par}"),
        "image.png": new Uint8Array([1, 2, 3]),
      }),
    );
    expect(extractRtfdText(packed)).toMatch(/Safari wrapped this/);
  });
});

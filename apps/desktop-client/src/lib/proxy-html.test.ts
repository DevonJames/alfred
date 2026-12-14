import { describe, expect, it } from "vitest";
import { prefixHtmlForProxy, relayFetchTimeoutMs, stripRelayProxyPrefix } from "./proxy-html.js";

describe("prefixHtmlForProxy", () => {
  it("prefixes root-absolute assets once", () => {
    const html = `<script src="/alfred-base.js"></script><a href="/notes">Notes</a>`;
    const out = prefixHtmlForProxy(html, "/proxy/abc");
    expect(out).toContain('src="/proxy/abc/alfred-base.js"');
    expect(out).toContain('href="/proxy/abc/notes"');
    expect(prefixHtmlForProxy(out, "/proxy/abc")).toBe(out);
  });

  it("leaves protocol-relative and remote URLs alone", () => {
    const html = `<script src="//cdn.example/x.js"></script><link href="https://fonts.g/css" />`;
    expect(prefixHtmlForProxy(html, "/proxy/abc")).toBe(html);
  });
});

describe("relayFetchTimeoutMs", () => {
  it("gives notes list longer than the default tunnel timeout", () => {
    expect(relayFetchTimeoutMs("/notes/list")).toBe(60_000);
    expect(relayFetchTimeoutMs("/api/notes")).toBe(60_000);
    expect(relayFetchTimeoutMs("/api/v1/notes")).toBe(60_000);
    expect(relayFetchTimeoutMs("/connect/health")).toBe(25_000);
  });
});

describe("notes page survives hub HTML rewrite", () => {
  it("does not turn the download filename regex into invalid flags", async () => {
    const { readFile } = await import("node:fs/promises");
    const { dirname, resolve } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const uiDir = resolve(dirname(fileURLToPath(import.meta.url)), "../ui");
    const html = await readFile(resolve(uiDir, "notes.html"), "utf8");
    expect(html).toContain("new RegExp");
    const rewritten = html.replace(/(["'`])\/(?!\/|proxy\/)/g, `$1/proxy/abc/`);
    expect(rewritten).not.toContain('"/proxy/abc/)');
    expect(rewritten).toContain("fetchApi(\"/proxy/abc/notes/list\")");
  });
});

describe("stripRelayProxyPrefix", () => {
  it("unwraps a doubled proxy prefix from hub HTML rewrite", () => {
    expect(stripRelayProxyPrefix("/proxy/abc//proxy/abc/notes/list")).toBe("/notes/list");
    expect(stripRelayProxyPrefix("/proxy/abc/notes/list")).toBe("/notes/list");
    expect(stripRelayProxyPrefix("/notes/list")).toBe("/notes/list");
  });
});

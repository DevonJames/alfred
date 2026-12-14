import { describe, expect, it } from "vitest";
import {
  fallbackNotesFromNodes,
  normalizeHandleParam,
  noteSummaryFromText,
  selectCollectionGraph,
  slugFromName,
  unionNodeIds,
  uniqueSlug,
} from "./public-collections.js";

describe("public collections", () => {
  it("slugs a collection name", () => {
    expect(slugFromName("ADHD October")).toBe("adhd-october");
    expect(slugFromName("  The USPTO / Barolo  ")).toBe("the-uspto-barolo");
    expect(slugFromName("!!!")).toBe("collection");
  });

  it("unions node ids without duplicates or blanks", () => {
    expect(unionNodeIds(["a", "b"], ["b", " c ", "", "d"])).toEqual(["a", "b", "c", "d"]);
    expect(unionNodeIds(["a"], [])).toEqual(["a"]);
  });

  it("keeps slugs unique", () => {
    expect(uniqueSlug("adhd-october", [])).toBe("adhd-october");
    expect(uniqueSlug("adhd-october", ["adhd-october"])).toBe("adhd-october-2");
    expect(uniqueSlug("adhd-october", ["adhd-october", "adhd-october-2"])).toBe("adhd-october-3");
  });

  it("normalizes handles", () => {
    expect(normalizeHandleParam("@Devon")).toBe("devon");
    expect(normalizeHandleParam("devon")).toBe("devon");
  });

  it("keeps only selected nodes and edges among them", () => {
    const nodes = [{ id: "a" }, { id: "b" }, { id: "c" }];
    const links = [
      { source: "a", target: "b", predicate: "relatedTo" },
      { source: "b", target: "c", predicate: "relatedTo" },
      { source: "a", target: "c", predicate: "mentions" },
    ];
    const picked = selectCollectionGraph(nodes, links, ["a", "c", "missing"]);
    expect(picked.nodes.map((n) => n.id)).toEqual(["a", "c"]);
    expect(picked.links).toEqual([{ source: "a", target: "c", predicate: "mentions" }]);
  });

  it("uses the first paragraph as a note summary", () => {
    expect(noteSummaryFromText("Opening keynote.\n\nOpening keynote.")).toBe("Opening keynote.");
    expect(noteSummaryFromText("   ")).toBe("");
  });

  it("lists episode nodes as fallback audio notes", () => {
    const notes = fallbackNotesFromNodes([
      { id: "obs", label: "Fact", type: "Observation", schemaType: null, degree: 1, text: "A fact" },
      {
        id: "ep",
        label: "Opening Keynote",
        type: "Episode",
        schemaType: "Event",
        degree: 4,
        text: "Summit recap.\n\nSummit recap.",
      },
    ]);
    expect(notes).toEqual([
      expect.objectContaining({
        id: "ep",
        title: "Opening Keynote",
        summary: "Summit recap.",
        transcript: "",
        photos: [],
      }),
    ]);
  });
});

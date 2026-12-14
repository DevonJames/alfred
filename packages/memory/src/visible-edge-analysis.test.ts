import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OipLocalMemoryProvider } from "./oip-local/provider.js";
import { logicalIdFromDid } from "./oip-local/ids.js";
import {
  analyzeVisibleEdges,
  MAX_VISIBLE_EDGE_NODES,
  parseVisibleEdgeProposal,
} from "./visible-edge-analysis.js";

describe("analyzeVisibleEdges", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    for (const d of dirs) await rm(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  async function tempProvider(): Promise<OipLocalMemoryProvider> {
    const root = await mkdtemp(path.join(tmpdir(), "alfred-visible-edges-"));
    dirs.push(root);
    return new OipLocalMemoryProvider(root);
  }

  it("parses event proposals from JSON", () => {
    const parsed = parseVisibleEdgeProposal(
      '{"links":[{"from":"N1","to":"N2","predicate":"about","reason":"same talk"}],"events":[{"name":"Google I/O 2024","searchQuery":"Google I/O 2024","summary":"keynote notes","members":["N1","N2"],"reason":"same keynote","startDate":"2024-05-14"}]}',
    );
    expect(parsed.links).toHaveLength(1);
    expect(parsed.events[0]?.name).toBe("Google I/O 2024");
    expect(parsed.events[0]?.members).toEqual(["N1", "N2"]);
  });

  it("refuses a view that is too large to analyze", async () => {
    const provider = await tempProvider();
    const ids = Array.from({ length: MAX_VISIBLE_EDGE_NODES + 1 }, (_, i) => `did:memory:n${i}`);
    await expect(analyzeVisibleEdges({ provider, nodeIds: ids, propose: async () => ({ links: [], events: [] }) })).rejects.toThrow(
      /Narrow the search/,
    );
  });

  it("creates a researched event and links the visible notes to it", async () => {
    const provider = await tempProvider();
    const noteA = await provider.createRecord("Observation", {
      name: "Voice note: keynote opening",
      text: "Sundar walked out and announced the new model at the outdoor keynote.",
      learnedAt: "2024-05-14T18:00:00.000Z",
    });
    const noteB = await provider.createRecord("Observation", {
      name: "Voice note: keynote demo",
      text: "The demo after the announcement showed the model answering on stage.",
      learnedAt: "2024-05-14T18:20:00.000Z",
    });

    const result = await analyzeVisibleEdges({
      provider,
      nodeIds: [noteA.id, noteB.id],
      view: { from: "Google", date: "2024-05-14" },
      propose: async ({ nodes }) => {
        const a = nodes.find((n) => n.name.includes("opening"));
        const b = nodes.find((n) => n.name.includes("demo"));
        return {
          links: [
            {
              from: a!.catalogId,
              to: b!.catalogId,
              predicate: "sameTopic",
              reason: "both describe the same keynote",
            },
          ],
          events: [
            {
              name: "Google I/O 2024",
              searchQuery: "Google I/O 2024 keynote",
              summary: "Two voice notes from the keynote",
              members: [a!.catalogId, b!.catalogId],
              reason: "same on-stage keynote",
              startDate: "2024-05-14",
            },
          ],
        };
      },
      research: async () =>
        "Google I/O 2024 was Google's developer keynote on May 14, 2024, where Gemini models were presented on stage.",
    });

    expect(result.linksCreated).toBe(1);
    expect(result.eventsCreated).toBe(1);
    expect(result.membersLinked).toBe(2);
    expect(result.events[0]?.researched).toBe(true);

    const events = provider.sqlite.findByName("Google I/O 2024", "Episode");
    expect(events).toHaveLength(1);
    const event = await provider.packages.readCurrent(events[0]!.logical_id);
    expect(event?.text).toContain("May 14, 2024");
    expect(event?.schemaType).toContain("Event");
    expect(event?.provenance?.extractionMethod).toBe("web_search");

    const linked = await provider.packages.readCurrent(logicalIdFromDid(noteA.id));
    const about = linked?.drefs?.about;
    const aboutList = Array.isArray(about) ? about : about ? [about] : [];
    expect(aboutList.some((id) => String(id).includes(events[0]!.logical_id) || String(id) === event?.id)).toBe(true);
  });

  it("does not create a generic event bucket", async () => {
    const provider = await tempProvider();
    const noteA = await provider.createRecord("Observation", {
      name: "Note A",
      text: "something about work",
    });
    const noteB = await provider.createRecord("Observation", {
      name: "Note B",
      text: "something else about work",
    });
    const result = await analyzeVisibleEdges({
      provider,
      nodeIds: [noteA.id, noteB.id],
      propose: async ({ nodes }) => ({
        links: [],
        events: [
          {
            name: "Google",
            searchQuery: "Google",
            summary: "too generic",
            members: nodes.map((n) => n.catalogId),
            reason: "search word",
          },
        ],
      }),
      research: async () => "should not be called",
    });
    expect(result.eventsCreated).toBe(0);
    expect(provider.sqlite.findByName("Google", "Episode")).toHaveLength(0);
  });

  it("creates the conference, its venue, and its host", async () => {
    const provider = await tempProvider();
    const noteA = await provider.createRecord("Observation", {
      name: "Voice note: keynote opening",
      text: "Recorded at the outdoor keynote.",
      learnedAt: "2024-05-14T18:00:00.000Z",
    });
    const noteB = await provider.createRecord("Observation", {
      name: "Voice note: keynote demo",
      text: "The demo was on the amphitheatre stage.",
      learnedAt: "2024-05-14T18:20:00.000Z",
    });

    const result = await analyzeVisibleEdges({
      provider,
      nodeIds: [noteA.id, noteB.id],
      view: { from: "Google", date: "2024-05-14" },
      propose: async ({ nodes: visible }) => ({
        links: [],
        events: [],
        nodes: [
          {
            ref: "C1",
            kind: "event",
            name: "Google I/O 2024",
            searchQuery: "Google I/O 2024",
            summary: "Developer conference these notes were recorded at",
            members: visible.map((n) => n.catalogId),
            startDate: "2024-05-14",
          },
          {
            ref: "P1",
            kind: "place",
            name: "Shoreline Amphitheatre",
            summary: "Outdoor venue in Mountain View, California.",
          },
          {
            ref: "O1",
            kind: "organization",
            name: "Google",
            summary: "Company that hosts Google I/O.",
          },
          {
            ref: "L1",
            kind: "place",
            name: "location",
            summary: "too generic to create",
          },
        ],
      }),
      research: async () =>
        "Google I/O 2024 was held at Shoreline Amphitheatre in Mountain View and hosted by Google.",
      extract: async () => [
        {
          ref: "S1",
          kind: "person",
          name: "Sundar Pichai",
          summary: "Opened the keynote.",
        },
      ],
    });

    expect(result.eventsCreated).toBe(1);
    expect(result.nodesCreated).toBe(3);
    expect(result.created.map((node) => node.name).sort()).toEqual([
      "Google",
      "Google I/O 2024",
      "Shoreline Amphitheatre",
      "Sundar Pichai",
    ]);

    const place = provider.sqlite
      .findByName("Shoreline Amphitheatre", "Entity")
      .find((row) => row.name === "Shoreline Amphitheatre");
    const org = provider.sqlite.findByName("Google", "Entity").find((row) => row.name === "Google");
    const person = provider.sqlite
      .findByName("Sundar Pichai", "Entity")
      .find((row) => row.name === "Sundar Pichai");
    expect(place?.schema_type).toContain("Place");
    expect(org?.schema_type).toContain("Organization");
    expect(person?.schema_type).toContain("Person");
    expect(provider.sqlite.findByName("location", "Entity")).toHaveLength(0);

    const event = provider.sqlite.findByName("Google I/O 2024", "Episode")[0]!;
    const edges = provider.sqlite.listAllEdges(200);
    const touches = (rowId: string | undefined, predicate: string) =>
      edges.some(
        (edge) =>
          edge.predicate === predicate &&
          rowId &&
          (edge.source_id === event.id || edge.source_id.endsWith(event.logical_id)) &&
          (edge.target_id === rowId || edge.target_id.endsWith(rowId)),
      );
    expect(touches(place?.id, "locatedAt")).toBe(true);
    expect(touches(org?.id, "relatedTo")).toBe(true);
  });
});

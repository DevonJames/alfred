/**
 * Analyze the memories currently visible in the graph.
 * Add missing edges and the records those memories imply: the event itself,
 * its venue, organizations, people, observations, artifacts, and assertions.
 */

import { filterLinkProposals, type LinkProposal } from "./link-discovery.js";
import type { OipLocalMemoryProvider } from "./oip-local/provider.js";
import { schemaOrgEvent, SCHEMA_ORG } from "./oip-local/schema-org.js";
import type { MemoryRevision } from "./oip-local/schemas.js";
import type { EdgeRow, RecordRow } from "./oip-local/indexes/sqlite-index.js";

export const MAX_VISIBLE_EDGE_NODES = 80;
export const MAX_VISIBLE_LINKS = 40;
export const MAX_VISIBLE_EVENTS = 3;
export const MAX_EVENT_MEMBERS = 16;
export const MAX_CREATED_NODES = 16;

export const CREATED_NODE_KINDS = [
  "person",
  "organization",
  "place",
  "event",
  "episode",
  "observation",
  "artifact",
  "assertion",
] as const;
export type CreatedNodeKind = (typeof CREATED_NODE_KINDS)[number];

const GENERIC_ACTOR_NAMES = new Set([
  "person",
  "people",
  "someone",
  "somebody",
  "speaker",
  "speakers",
  "attendee",
  "attendees",
  "host",
  "organizer",
  "company",
  "organization",
  "org",
]);

const GENERIC_PLACE_NAMES = new Set([
  "place",
  "location",
  "venue",
  "city",
  "site",
  "where",
  "address",
]);

const GENERIC_EVENT_NAMES = new Set([
  "event",
  "events",
  "meeting",
  "meetings",
  "notes",
  "note",
  "audio",
  "recording",
  "recordings",
  "memories",
  "memory",
  "google",
  "search",
  "stuff",
  "things",
  "misc",
  "general",
]);

const CONTENT_TYPES = new Set(["Artifact", "Episode", "Observation", "Entity"]);

export interface VisibleEdgeView {
  from?: string;
  to?: string;
  date?: string;
  added?: string;
}

export interface VisibleEdgeProgress {
  label: string;
  percent: number;
  current: number;
  total: number;
}

export type VisibleEdgeProgressHandler = (
  progress: VisibleEdgeProgress,
) => void | Promise<void>;

export interface VisibleNodeContext {
  catalogId: string;
  id: string;
  logicalId: string;
  name: string;
  recordType: string;
  kind: string;
  excerpt: string;
}

export interface EventProposal {
  ref?: string;
  kind?: "event" | "episode";
  name: string;
  searchQuery: string;
  summary: string;
  members: string[];
  reason: string;
  startDate?: string;
}

export interface CreatedNodeProposal {
  ref: string;
  kind: CreatedNodeKind;
  name: string;
  summary: string;
  searchQuery?: string;
  startDate?: string;
  members?: string[];
  /** Assertion endpoints, catalog ids or refs such as N1 and P1. */
  subject?: string;
  object?: string;
  predicate?: string;
}

export interface VisibleEdgeProposal {
  links: LinkProposal[];
  events: EventProposal[];
  nodes: CreatedNodeProposal[];
}

export type VisibleEdgeProposer = (input: {
  nodes: VisibleNodeContext[];
  catalogText: string;
  existingLinks: string;
  view: VisibleEdgeView;
}) => Promise<VisibleEdgeProposal>;

export type EventResearcher = (input: {
  name: string;
  searchQuery: string;
  summary: string;
  excerpts: string;
  kind?: string;
}) => Promise<string>;

export type EventContextExtractor = (input: {
  eventName: string;
  description: string;
  excerpts: string;
  existingNames: string[];
}) => Promise<CreatedNodeProposal[]>;

export interface CreatedNodeResult {
  kind: CreatedNodeKind;
  name: string;
  reused: boolean;
}

export interface VisibleEdgeAnalysisResult {
  visible: number;
  linksCreated: number;
  linksSkipped: number;
  eventsCreated: number;
  eventsReused: number;
  membersLinked: number;
  nodesCreated: number;
  nodesReused: number;
  samples: Array<{ from: string; predicate: string; to: string; reason: string }>;
  events: Array<{ name: string; members: string[]; reused: boolean; researched: boolean }>;
  created: CreatedNodeResult[];
}

function asDid(id: string): string {
  return id.startsWith("did:memory:") ? id : `did:memory:${id}`;
}

function logicalOf(id: string): string {
  return id.replace(/^did:memory:/, "").split("#")[0]!;
}

function clip(text: string, max: number): string {
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function normName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  const slice = start >= 0 && end > start ? trimmed.slice(start, end + 1) : trimmed;
  try {
    const parsed = JSON.parse(slice) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    .map((id) => id.trim());
}

function parseNodeRecord(rec: Record<string, unknown>, fallbackRef: string): CreatedNodeProposal | null {
  const kindRaw = typeof rec.kind === "string" ? rec.kind.trim().toLowerCase() : "";
  const kind = (CREATED_NODE_KINDS as readonly string[]).includes(kindRaw)
    ? (kindRaw as CreatedNodeKind)
    : null;
  const name = typeof rec.name === "string" ? rec.name.trim() : "";
  if (!kind || !name) return null;
  const ref = typeof rec.ref === "string" && rec.ref.trim() ? rec.ref.trim() : fallbackRef;
  const summary = typeof rec.summary === "string" ? rec.summary.trim() : "";
  const searchQuery = typeof rec.searchQuery === "string" ? rec.searchQuery.trim() : "";
  const startDate = typeof rec.startDate === "string" ? rec.startDate.trim() : "";
  const subject = typeof rec.subject === "string" ? rec.subject.trim() : "";
  const object = typeof rec.object === "string" ? rec.object.trim() : "";
  const predicate = typeof rec.predicate === "string" ? rec.predicate.trim() : "";
  return {
    ref,
    kind,
    name,
    summary,
    ...(searchQuery ? { searchQuery } : {}),
    ...(startDate ? { startDate } : {}),
    members: stringList(rec.members),
    ...(subject ? { subject } : {}),
    ...(object ? { object } : {}),
    ...(predicate ? { predicate } : {}),
  };
}

export function parseVisibleEdgeProposal(raw: string): VisibleEdgeProposal {
  const parsed = parseJsonObject(raw);
  const links: LinkProposal[] = [];
  if (Array.isArray(parsed?.links)) {
    for (const item of parsed.links) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const from = typeof rec.from === "string" ? rec.from.trim() : "";
      const to = typeof rec.to === "string" ? rec.to.trim() : "";
      const predicate = typeof rec.predicate === "string" ? rec.predicate.trim() : "relatedTo";
      const reason = typeof rec.reason === "string" ? rec.reason.trim() : "";
      if (!from || !to) continue;
      links.push({ from, to, predicate, reason });
    }
  }
  const events: EventProposal[] = [];
  const nodes: CreatedNodeProposal[] = [];
  const pushEvent = (rec: Record<string, unknown>, ref?: string, kind: "event" | "episode" = "event") => {
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    if (!name) return;
    const searchQuery = typeof rec.searchQuery === "string" ? rec.searchQuery.trim() : name;
    const summary = typeof rec.summary === "string" ? rec.summary.trim() : "";
    const reason = typeof rec.reason === "string" ? rec.reason.trim() : summary;
    const startDate = typeof rec.startDate === "string" ? rec.startDate.trim() : "";
    const eventRef = ref || (typeof rec.ref === "string" ? rec.ref.trim() : "");
    events.push({
      ...(eventRef ? { ref: eventRef } : {}),
      kind,
      name,
      searchQuery: searchQuery || name,
      summary,
      members: stringList(rec.members),
      reason,
      ...(startDate ? { startDate } : {}),
    });
  };
  if (Array.isArray(parsed?.events)) {
    for (const item of parsed.events) {
      if (!item || typeof item !== "object") continue;
      pushEvent(item as Record<string, unknown>);
    }
  }
  if (Array.isArray(parsed?.nodes)) {
    let index = 0;
    for (const item of parsed.nodes) {
      if (!item || typeof item !== "object") continue;
      index += 1;
      const node = parseNodeRecord(item as Record<string, unknown>, `C${index}`);
      if (!node) continue;
      if (node.kind === "event" || node.kind === "episode") {
        pushEvent(
          item as Record<string, unknown>,
          node.ref,
          node.kind === "episode" ? "episode" : "event",
        );
        continue;
      }
      if (node.kind === "assertion" && node.subject && node.object) {
        links.push({
          from: node.subject,
          to: node.object,
          predicate: node.predicate || "relatedTo",
          reason: node.summary || node.name,
        });
        continue;
      }
      nodes.push(node);
    }
  }
  return { links, events, nodes };
}

export function visibleEdgePrompt(input: {
  catalogText: string;
  existingLinks: string;
  view: VisibleEdgeView;
}): string {
  const lens = [
    input.view.from ? `From search: ${input.view.from}` : "",
    input.view.to ? `To search: ${input.view.to}` : "",
    input.view.date ? `Date filter: ${input.view.date}` : "",
    input.view.added ? `Added filter: ${input.view.added}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  return `You are looking at the memories currently visible in Alfred's graph. The user filtered the view and wants the missing records and the edges between them.

${lens || "No extra search lens was provided."}

Each line is one visible node:
catalogId | type | name | excerpt

Visible nodes:
${input.catalogText}

Links that already exist among them (do not repeat these):
${input.existingLinks || "(none)"}

Create what is missing from this view. Edges alone are not enough.

1) New nodes. Kinds: person, organization, place, event, episode, observation, artifact.
- event: the real-world event these notes belong to. A conference, launch, keynote, trip, trial, or meeting must be named specifically ("Google I/O 2024"), never the search word and never a generic bucket ("notes", "Google", "meeting", "conference"). Include searchQuery, a one-sentence summary, optional startDate as YYYY-MM-DD, and members: the catalog ids of the notes, transcripts, artifacts, and observations that belong to it.
- place: where that event happened, when the notes or public knowledge of the event identify a venue or city ("Shoreline Amphitheatre", "Mountain View"). Do not name it "location" or "venue".
- organization: the host, company, or group ("Google").
- person: a named person who is not already a visible node.
- observation: one concrete fact from the notes that is not already its own node.
- artifact: a named document, slide deck, recording, or photo that is discussed but is not already a node.
- episode: a distinct session inside a larger event, only when the notes separate it from the event itself.
Give every new node a ref (P1, O1, C1). Do not duplicate a visible node's name. Skip a node you cannot name specifically.

2) Links among visible catalog ids and the new refs. Predicates: relatedTo, about, locatedAt, sameTopic.
- Notes about the event use about, from the note to the event ref.
- The event's venue uses locatedAt, from the event ref to the place ref.
- The host uses relatedTo, from the event ref to the organization ref.
Do not attach every assertion.

If the notes are only loosely about the same topic, do not invent an event.
Do not propose more than ${MAX_VISIBLE_LINKS} links, ${MAX_VISIBLE_EVENTS} events, or ${MAX_CREATED_NODES} nodes.

Return JSON only:
{
  "nodes":[
    {"ref":"C1","kind":"event","name":"Google I/O 2024","searchQuery":"Google I/O 2024","summary":"Developer conference the notes were recorded at","startDate":"2024-05-14","members":["N1","N4"]},
    {"ref":"P1","kind":"place","name":"Shoreline Amphitheatre","summary":"Mountain View venue where Google I/O 2024 was held"},
    {"ref":"O1","kind":"organization","name":"Google","summary":"Host of Google I/O"}
  ],
  "links":[
    {"from":"N1","to":"C1","predicate":"about","reason":"note from the conference"},
    {"from":"C1","to":"P1","predicate":"locatedAt","reason":"conference venue"},
    {"from":"C1","to":"O1","predicate":"relatedTo","reason":"hosted by Google"}
  ]
}`
}

function kindOf(row: RecordRow, rev: MemoryRevision | null): string {
  const entityClass = String(rev?.alfred?.entityClass ?? "").trim();
  if (row.record_type === "Episode") return entityClass ? `Episode/${entityClass}` : "Episode";
  if (entityClass) return `${row.record_type}/${entityClass}`;
  return row.schema_type?.split("/").pop() || row.record_type;
}

async function loadVisibleNodes(
  provider: OipLocalMemoryProvider,
  nodeIds: string[],
): Promise<VisibleNodeContext[]> {
  provider.sqlite.open();
  const nodes: VisibleNodeContext[] = [];
  const seen = new Set<string>();
  for (const rawId of nodeIds) {
    const row =
      provider.sqlite.getRecord(rawId) ??
      provider.sqlite.getRecord(asDid(rawId)) ??
      provider.sqlite.getRecord(logicalOf(rawId));
    if (!row || seen.has(row.id)) continue;
    const rev = await provider.packages.readCurrent(row.logical_id);
    const name = clip(row.name || rev?.name || row.logical_id, 80);
    if (!name || name.startsWith("[superseded]")) continue;
    seen.add(row.id);
    const excerpt = clip(String(rev?.text || row.search_text || ""), 280);
    nodes.push({
      catalogId: `N${nodes.length + 1}`,
      id: asDid(row.id),
      logicalId: row.logical_id,
      name,
      recordType: row.record_type,
      kind: kindOf(row, rev),
      excerpt,
    });
    if (nodes.length >= MAX_VISIBLE_EDGE_NODES) break;
  }
  return nodes;
}

function existingLinkLines(nodes: VisibleNodeContext[], edges: EdgeRow[]): string {
  const ids = new Set(nodes.map((n) => asDid(n.id)));
  const byId = new Map(nodes.map((n) => [asDid(n.id), n.catalogId]));
  const lines: string[] = [];
  for (const edge of edges) {
    const source = byId.get(asDid(edge.source_id));
    const target = byId.get(asDid(edge.target_id));
    if (!source || !target) continue;
    if (!ids.has(asDid(edge.source_id)) || !ids.has(asDid(edge.target_id))) continue;
    lines.push(`${source} ${edge.predicate} ${target}`);
    if (lines.length >= 80) break;
  }
  return lines.join("\n");
}

function formatCatalog(nodes: VisibleNodeContext[]): string {
  return nodes
    .map((n) => `${n.catalogId} | ${n.recordType} | ${n.name} | ${n.excerpt}`)
    .join("\n");
}

const ANALYSIS_TIMEOUT_MS = 10 * 60 * 1000;
const RESEARCH_TIMEOUT_MS = 3 * 60 * 1000;

function isTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = "name" in err ? String(err.name) : "";
  const message = "message" in err ? String(err.message) : "";
  return name === "TimeoutError" || name === "AbortError" || /timeout|aborted/i.test(message);
}

async function withHeartbeat<T>(
  work: Promise<T>,
  tick: () => void | Promise<void>,
  everyMs = 5000,
): Promise<T> {
  const timer = setInterval(() => {
    void tick();
  }, everyMs);
  timer.unref?.();
  try {
    return await work;
  } finally {
    clearInterval(timer);
  }
}

/**
 * Stream a Responses API call with reasoning turned off.
 * Chat completions on the same model sit silent until a gateway cuts them at ~60s.
 */
async function streamResponsesText(opts: {
  apiKey: string;
  model: string;
  messages: Array<{ role: string; content: string }>;
  timeoutMs: number;
  onTick?: () => void | Promise<void>;
}): Promise<string> {
  const { completeChatIfLocal } = await import("@alfred/provider-local");
  const local = await completeChatIfLocal({
    messages: opts.messages,
    json: true,
    timeoutMs: opts.timeoutMs,
  });
  if (local !== undefined) return local;
  const res = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    signal: AbortSignal.timeout(opts.timeoutMs),
    headers: {
      authorization: `Bearer ${opts.apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: opts.model,
      stream: true,
      reasoning: { effort: "none" },
      text: { format: { type: "json_object" } },
      input: opts.messages.map((message) => ({
        role: message.role,
        content: message.content,
      })),
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    let message = "";
    try {
      message = String((JSON.parse(body) as { error?: { message?: string } }).error?.message ?? "");
    } catch {
      message = body.slice(0, 400);
    }
    throw new Error(message || `Edge analysis failed (${res.status})`);
  }
  if (!res.body) throw new Error("Edge analysis returned an empty stream");

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let content = "";
  let lastTick = Date.now();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const data = trimmed.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      try {
        const json = JSON.parse(data) as {
          type?: string;
          delta?: string;
          message?: string;
          error?: { message?: string };
          text?: string;
          choices?: Array<{ delta?: { content?: string } }>;
        };
        if (json.type === "error" || json.type === "response.failed") {
          throw new Error(json.message || json.error?.message || "Edge analysis failed");
        }
        const delta = json.delta ?? json.choices?.[0]?.delta?.content ?? json.text;
        if (
          typeof delta === "string" &&
          (json.type === "response.output_text.delta" ||
            json.type === "response.text.delta" ||
            json.type === "content.delta" ||
            json.choices)
        ) {
          content += delta;
        }
      } catch (err) {
        if (err instanceof SyntaxError) continue;
        throw err;
      }
    }
    if (Date.now() - lastTick > 4000) {
      lastTick = Date.now();
      await opts.onTick?.();
    }
  }
  if (!content.trim()) throw new Error("Edge analysis returned no text from the model");
  return content;
}

async function progress(
  onProgress: VisibleEdgeProgressHandler | undefined,
  label: string,
  percent: number,
  current = 0,
  total = 0,
): Promise<void> {
  await onProgress?.({ label, percent, current, total });
}

export async function defaultVisibleEdgeProposer(
  input: {
    nodes: VisibleNodeContext[];
    catalogText: string;
    existingLinks: string;
    view: VisibleEdgeView;
  },
  onTick?: () => void | Promise<void>,
): Promise<VisibleEdgeProposal> {
  const { isLocalOnly } = await import("@alfred/core");
  const key = process.env.OPENAI_API_KEY?.trim() || "";
  if (!key && !isLocalOnly()) throw new Error("Analyze and Create Edges needs OPENAI_API_KEY");
  const model = process.env.OPENAI_DOCS_EXTRACT_MODEL?.trim() || "gpt-5.6-terra";
  console.log(`[analyze-edges] model ${model} via responses stream`);
  try {
    const content = await streamResponsesText({
      apiKey: key,
      model,
      timeoutMs: ANALYSIS_TIMEOUT_MS,
      onTick,
      messages: [
        {
          role: "system",
          content:
            "You add the missing records and edges for the visible memory graph as JSON. Include the event, its venue, and its host when the notes support them. Never return prose outside JSON.",
        },
        {
          role: "user",
          content: visibleEdgePrompt({
            catalogText: input.catalogText,
            existingLinks: input.existingLinks,
            view: input.view,
          }),
        },
      ],
    });
    return parseVisibleEdgeProposal(content);
  } catch (err) {
    if (isTimeoutError(err)) {
      throw new Error(
        "Analyze and Create Edges is still waiting on the model after 10 minutes. Narrow the visible set and try again.",
      );
    }
    throw err instanceof Error ? err : new Error(String(err));
  }
}

async function duckDuckGoSnippets(query: string): Promise<string> {
  const q = query.trim();
  if (!q) return "";
  try {
    const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, {
      signal: AbortSignal.timeout(10_000),
      headers: {
        "user-agent": "Mozilla/5.0 (compatible; AlfredMemory/1.0)",
        accept: "text/html",
      },
    });
    if (!res.ok) return "";
    const html = await res.text();
    const snippets: string[] = [];
    const re =
      /class="result__a"[^>]*>([\s\S]*?)<\/a>[\s\S]{0,500}?class="result__snippet"[^>]*>([\s\S]*?)<\//gi;
    let match: RegExpExecArray | null;
    while ((match = re.exec(html)) && snippets.length < 5) {
      const title = match[1]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      const snippet = match[2]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      if (title) snippets.push(`${title}: ${snippet}`);
    }
    return snippets.join("\n");
  } catch {
    return "";
  }
}

/** Web-backed description of a proposed event. Falls back to the local hypothesis. */
export async function researchEventDescription(input: {
  name: string;
  searchQuery: string;
  summary: string;
  excerpts: string;
  kind?: string;
}): Promise<string> {
  const key = process.env.OPENAI_API_KEY?.trim();
  const fallback = clip(input.summary || input.name, 600);
  const snippets = await duckDuckGoSnippets(input.searchQuery || input.name);
  const model =
    process.env.ALFRED_EDGE_ANALYSIS_SEARCH_MODEL?.trim() ||
    process.env.ALFRED_NEWS_DIG_MODEL?.trim() ||
    "gpt-4.1";
  const kind = input.kind === "place" || input.kind === "organization" ? input.kind : "event";
  const ask =
    kind === "place"
      ? "Search the web and write a factual description of this place for a personal memory: what it is, where it is, and how it relates to the notes. 3 to 6 sentences."
      : kind === "organization"
        ? "Search the web and write a factual description of this organization for a personal memory: what it is and how it relates to the notes. 3 to 6 sentences."
        : "Search the web and write a factual description of this event for a personal memory: what it was, when, where, who hosted it, and what happened. Name the venue and the host organization when they are publicly known. 4 to 8 sentences.";
  const user =
    `${kind[0]!.toUpperCase()}${kind.slice(1)} name: ${input.name}\n` +
    `Search query: ${input.searchQuery || input.name}\n` +
    `Hypothesis from the user's notes: ${input.summary || "(none)"}\n` +
    `Excerpts from those notes:\n${input.excerpts || "(none)"}\n` +
    (snippets ? `\nWeb snippets:\n${snippets}\n` : "") +
    `\n${ask} Plain text. If the web does not confirm it, say what the notes support and what is uncertain. Do not invent quotes.`;

  const { completeChatIfLocal } = await import("@alfred/provider-local");
  try {
    const local = await completeChatIfLocal({
      messages: [
        { role: "system", content: "Write from the notes and snippets. Do not invent quotes. Say what is uncertain." },
        { role: "user", content: user },
      ],
      timeoutMs: RESEARCH_TIMEOUT_MS,
    });
    if (local !== undefined) return local;
  } catch {
    return fallback;
  }
  if (!key) return fallback;

  try {
    const res = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      signal: AbortSignal.timeout(RESEARCH_TIMEOUT_MS),
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model,
        tools: [{ type: "web_search" }],
        tool_choice: "auto",
        input: [
          {
            role: "system",
            content:
              "You write factual memory descriptions of real-world events. No markdown, no preamble.",
          },
          { role: "user", content: user },
        ],
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as {
        output_text?: string;
        output?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }>;
      };
      const direct = data.output_text?.trim();
      if (direct) return clip(direct, 4000);
      const parts: string[] = [];
      for (const item of data.output ?? []) {
        if (item.type !== "message") continue;
        for (const part of item.content ?? []) {
          if (part.text?.trim()) parts.push(part.text.trim());
        }
      }
      const joined = parts.join("\n").trim();
      if (joined) return clip(joined, 4000);
    }
  } catch {
    /* fall through to chat completion with snippets */
  }

  if (!snippets) return fallback;
  try {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      signal: AbortSignal.timeout(RESEARCH_TIMEOUT_MS),
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: process.env.OPENAI_DOCS_EXTRACT_MODEL?.trim() || "gpt-5.6-terra",
        messages: [
          {
            role: "system",
            content: "Write a factual memory description from the provided web snippets. Plain text.",
          },
          { role: "user", content: user },
        ],
      }),
    });
    if (!res.ok) return fallback;
    const body = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return clip(body.choices?.[0]?.message?.content?.trim() || fallback, 4000);
  } catch {
    return fallback;
  }
}

function contentMembers(nodes: VisibleNodeContext[], memberIds: string[]): VisibleNodeContext[] {
  const byCatalog = new Map(nodes.map((n) => [n.catalogId, n]));
  const out: VisibleNodeContext[] = [];
  const seen = new Set<string>();
  for (const id of memberIds) {
    const node = byCatalog.get(id);
    if (!node || seen.has(node.id) || !CONTENT_TYPES.has(node.recordType)) continue;
    seen.add(node.id);
    out.push(node);
    if (out.length >= MAX_EVENT_MEMBERS) break;
  }
  return out;
}

async function findExistingEvent(
  provider: OipLocalMemoryProvider,
  name: string,
): Promise<MemoryRevision | null> {
  const key = normName(name);
  const rows = provider.sqlite.findByName(name, "Episode");
  for (const row of rows) {
    if (normName(row.name ?? "") !== key) continue;
    const rev = await provider.packages.readCurrent(row.logical_id);
    if (rev) return rev;
  }
  return null;
}

async function attachAbout(
  provider: OipLocalMemoryProvider,
  memberId: string,
  eventId: string,
  reason: string,
  learnedAt: string,
): Promise<boolean> {
  const rec = await provider.packages.readCurrent(logicalOf(memberId));
  if (!rec) return false;
  const event = asDid(eventId);
  const current = rec.drefs?.about;
  const list = Array.isArray(current) ? current.map(String) : current ? [String(current)] : [];
  if (list.some((id) => asDid(id) === event)) return false;
  list.push(event);
  await provider.updateRecord(
    memberId,
    {
      drefs: { about: list.length === 1 ? list[0] : list },
    },
    { reindex: false },
  );
  await provider.createRecord(
    "Assertion",
    {
      name: "about",
      text: reason,
      predicate: "about",
      subject: asDid(memberId),
      object: event,
      schemaType: SCHEMA_ORG.Thing,
      schema: { "@type": "Statement", name: "about" },
      alfred: {
        visibility: "private" as const,
        confidence: 0.75,
        assertionType: "inferred" as const,
      },
      learnedAt,
      provenance: {
        sourceType: "visible_edge_analysis",
        extractionMethod: "event_link",
        learnedAt,
      },
      drefs: { subject: asDid(memberId), object: event },
    },
    undefined,
    { reindex: false },
  );
  return true;
}

function isGenericCreatedName(kind: CreatedNodeKind | "event" | "episode", name: string): boolean {
  const key = normName(name);
  if (key.length < 2) return true;
  if (kind === "person" || kind === "organization") return GENERIC_ACTOR_NAMES.has(key);
  if (kind === "place") return GENERIC_PLACE_NAMES.has(key) || key.length < 3;
  return GENERIC_EVENT_NAMES.has(key) || GENERIC_PLACE_NAMES.has(key) || key.length < 3;
}

function specForKind(
  kind: CreatedNodeKind,
  name: string,
): {
  recordType: "Entity" | "Episode" | "Observation" | "Artifact";
  schemaType: string;
  schema: Record<string, unknown>;
  entityClass: string;
} {
  if (kind === "organization") {
    return {
      recordType: "Entity",
      schemaType: SCHEMA_ORG.Organization,
      schema: { "@type": "Organization", name },
      entityClass: "Organization",
    };
  }
  if (kind === "place") {
    return {
      recordType: "Entity",
      schemaType: SCHEMA_ORG.Place,
      schema: { "@type": "Place", name },
      entityClass: "Place",
    };
  }
  if (kind === "person") {
    return {
      recordType: "Entity",
      schemaType: SCHEMA_ORG.Person,
      schema: { "@type": "Person", name },
      entityClass: "Person",
    };
  }
  if (kind === "artifact") {
    return {
      recordType: "Artifact",
      schemaType: SCHEMA_ORG.DigitalDocument,
      schema: { "@type": "DigitalDocument", name },
      entityClass: "artifact",
    };
  }
  if (kind === "observation") {
    return {
      recordType: "Observation",
      schemaType: SCHEMA_ORG.Thing,
      schema: { "@type": "Thing", name },
      entityClass: "observation",
    };
  }
  return {
    recordType: "Episode",
    schemaType: SCHEMA_ORG.Event,
    schema: schemaOrgEvent(name),
    entityClass: kind === "episode" ? "episode" : "event",
  };
}

async function findExistingNamed(
  provider: OipLocalMemoryProvider,
  name: string,
  recordType: string,
  schemaNeedle: string,
): Promise<MemoryRevision | null> {
  const key = normName(name);
  const rows = provider.sqlite.findByName(name, recordType);
  for (const row of rows) {
    if (normName(row.name ?? "") !== key) continue;
    if (schemaNeedle && !(row.schema_type ?? "").includes(schemaNeedle)) continue;
    const rev = await provider.packages.readCurrent(row.logical_id);
    if (rev) return rev;
  }
  return null;
}

async function createDescribedNode(
  provider: OipLocalMemoryProvider,
  proposal: CreatedNodeProposal,
  text: string,
  learnedAt: string,
): Promise<{ rev: MemoryRevision; reused: boolean }> {
  const spec = specForKind(proposal.kind, proposal.name);
  const schemaNeedle =
    proposal.kind === "organization"
      ? "Organization"
      : proposal.kind === "place"
        ? "Place"
        : proposal.kind === "person"
          ? "Person"
          : "";
  const existing = await findExistingNamed(provider, proposal.name, spec.recordType, schemaNeedle);
  if (existing) {
    if (text.length > (existing.text?.length ?? 0) + 40) {
      const updated = await provider.updateRecord(existing.id, { text }, { reindex: false });
      return { rev: updated, reused: true };
    }
    return { rev: existing, reused: true };
  }
  const rev = await provider.createRecord(
    spec.recordType,
    {
      name: proposal.name,
      text,
      schemaType: spec.schemaType,
      schema: { ...spec.schema, description: text },
      alfred: {
        entityClass: spec.entityClass,
        visibility: "private" as const,
        confidence: 0.72,
      },
      learnedAt,
      provenance: {
        sourceType: "visible_edge_analysis",
        extractionMethod: "visible_context",
        learnedAt,
      },
    },
    undefined,
    { reindex: false },
  );
  return { rev, reused: false };
}

async function writeInferredLink(
  provider: OipLocalMemoryProvider,
  fromId: string,
  toId: string,
  predicate: string,
  reason: string,
  learnedAt: string,
): Promise<void> {
  const source = await provider.packages.readCurrent(logicalOf(fromId));
  if (source) {
    const current = source.drefs?.[predicate];
    const list = Array.isArray(current) ? current.map(String) : current ? [String(current)] : [];
    const target = asDid(toId);
    if (!list.some((id) => asDid(id) === target)) {
      list.push(target);
      await provider.updateRecord(
        fromId,
        { drefs: { [predicate]: list.length === 1 ? list[0] : list } },
        { reindex: false },
      );
    }
  }
  await provider.createRecord(
    "Assertion",
    {
      name: predicate,
      text: reason,
      predicate,
      subject: fromId,
      object: toId,
      schemaType: SCHEMA_ORG.Thing,
      schema: { "@type": "Statement", name: predicate },
      alfred: {
        visibility: "private" as const,
        confidence: 0.7,
        assertionType: "inferred" as const,
      },
      learnedAt,
      provenance: {
        sourceType: "visible_edge_analysis",
        extractionMethod: "visible_edge_analysis",
        learnedAt,
      },
      drefs: { subject: fromId, object: toId },
    },
    undefined,
    { reindex: false },
  );
}

/** Pull the venue, host, and people out of a researched event description. */
export async function extractEventContext(input: {
  eventName: string;
  description: string;
  excerpts: string;
  existingNames: string[];
}): Promise<CreatedNodeProposal[]> {
  const { isLocalOnly } = await import("@alfred/core");
  const key = process.env.OPENAI_API_KEY?.trim() || "";
  if (!key && !isLocalOnly()) return [];
  const model = process.env.OPENAI_DOCS_EXTRACT_MODEL?.trim() || "gpt-5.6-terra";
  try {
    const content = await streamResponsesText({
      apiKey: key,
      model,
      timeoutMs: RESEARCH_TIMEOUT_MS,
      messages: [
        {
          role: "system",
          content: "Extract missing memory nodes as JSON. No prose outside JSON.",
        },
        {
          role: "user",
          content:
            `Event: ${input.eventName}\n` +
            `Description:\n${input.description}\n\n` +
            `Notes:\n${input.excerpts || "(none)"}\n\n` +
            `Already recorded, do not repeat these names:\n${input.existingNames.join(", ") || "(none)"}\n\n` +
            "Return the nodes this event still needs: the place it happened (venue or city), the host organization, named people, and at most two concrete observations or artifacts that are not already listed. Kinds: place, organization, person, observation, artifact. Each needs ref, kind, name, and summary. Omit anything you cannot name specifically. Do not return the event itself.\n" +
            '{"nodes":[{"ref":"P1","kind":"place","name":"Shoreline Amphitheatre","summary":"Mountain View venue for the event"}]}',
        },
      ],
    });
    return parseVisibleEdgeProposal(content).nodes.filter(
      (node) => node.kind !== "event" && node.kind !== "episode" && node.kind !== "assertion",
    );
  } catch (err) {
    console.warn(
      "[analyze-edges] context extract failed:",
      err instanceof Error ? err.message : err,
    );
    return [];
  }
}

export async function analyzeVisibleEdges(opts: {
  provider: OipLocalMemoryProvider;
  nodeIds: string[];
  view?: VisibleEdgeView;
  propose?: VisibleEdgeProposer;
  research?: EventResearcher;
  extract?: EventContextExtractor;
  onProgress?: VisibleEdgeProgressHandler;
}): Promise<VisibleEdgeAnalysisResult> {
  const ids = [...new Set(opts.nodeIds.map((id) => id.trim()).filter(Boolean))];
  if (ids.length < 2) {
    throw new Error("Narrow the graph to at least two visible memories first.");
  }
  if (ids.length > MAX_VISIBLE_EDGE_NODES) {
    throw new Error(
      `This view has ${ids.length} nodes. Narrow the search to ${MAX_VISIBLE_EDGE_NODES} or fewer before analyzing edges.`,
    );
  }

  await progress(opts.onProgress, "Reading visible memories…", 8, 0, ids.length);
  const nodes = await loadVisibleNodes(opts.provider, ids);
  if (nodes.length < 2) {
    throw new Error("Not enough visible memories to analyze.");
  }

  const edges = opts.provider.sqlite.listAllEdges(40_000);
  const catalogText = formatCatalog(nodes);
  const existingLinks = existingLinkLines(nodes, edges);
  const view = opts.view ?? {};

  await progress(opts.onProgress, "Looking for missing connections…", 25, nodes.length, nodes.length);
  const analyzeStarted = Date.now();
  const tickAnalyze = async () => {
    const seconds = Math.max(1, Math.round((Date.now() - analyzeStarted) / 1000));
    await progress(
      opts.onProgress,
      `Still analyzing… ${seconds}s`,
      32,
      nodes.length,
      nodes.length,
    );
  };
  const proposer =
    opts.propose ??
    ((input: Parameters<VisibleEdgeProposer>[0]) => defaultVisibleEdgeProposer(input, tickAnalyze));
  const proposed = await withHeartbeat(
    proposer({ nodes, catalogText, existingLinks, view }),
    tickAnalyze,
  );

  const foldedEvents = [...(proposed.events ?? [])];
  const foldedNodes: CreatedNodeProposal[] = [];
  const foldedLinks = [...(proposed.links ?? [])];
  for (const node of proposed.nodes ?? []) {
    if (node.kind === "event" || node.kind === "episode") {
      foldedEvents.push({
        ref: node.ref,
        kind: node.kind === "episode" ? "episode" : "event",
        name: node.name,
        searchQuery: node.searchQuery || node.name,
        summary: node.summary,
        members: node.members ?? [],
        reason: node.summary,
        ...(node.startDate ? { startDate: node.startDate } : {}),
      });
      continue;
    }
    if (node.kind === "assertion" && node.subject && node.object) {
      foldedLinks.push({
        from: node.subject,
        to: node.object,
        predicate: node.predicate || "relatedTo",
        reason: node.summary || node.name,
      });
      continue;
    }
    foldedNodes.push(node);
  }

  const contentIds = nodes.filter((n) => CONTENT_TYPES.has(n.recordType)).map((n) => n.catalogId);
  const takenNames = new Set(nodes.map((n) => normName(n.name)));
  const acceptedNodes: CreatedNodeProposal[] = [];
  const seenNodeNames = new Set<string>();
  const considerNode = (proposal: CreatedNodeProposal): CreatedNodeProposal | null => {
    if (proposal.kind === "event" || proposal.kind === "episode" || proposal.kind === "assertion") {
      return null;
    }
    const name = clip(proposal.name, 80);
    const key = normName(name);
    if (
      !name ||
      isGenericCreatedName(proposal.kind, name) ||
      seenNodeNames.has(key) ||
      takenNames.has(key)
    ) {
      return null;
    }
    seenNodeNames.add(key);
    const next = { ...proposal, name };
    acceptedNodes.push(next);
    return next;
  };
  for (const proposal of foldedNodes) {
    if (acceptedNodes.length >= MAX_CREATED_NODES) break;
    considerNode(proposal);
  }

  const acceptedEvents: Array<{
    proposal: EventProposal;
    members: VisibleNodeContext[];
    reuse: MemoryRevision | null;
  }> = [];
  const seenEventNames = new Set<string>();
  for (const proposal of foldedEvents) {
    const name = clip(proposal.name, 80);
    const key = normName(name);
    if (!name || isGenericCreatedName(proposal.kind ?? "event", name) || seenEventNames.has(key)) continue;
    let members = contentMembers(nodes, proposal.members);
    if (members.length < 2) members = contentMembers(nodes, contentIds);
    if (members.length < 2) continue;
    seenEventNames.add(key);
    const reuse = await findExistingEvent(opts.provider, name);
    acceptedEvents.push({
      proposal: { ...proposal, name, ref: proposal.ref || `EV${acceptedEvents.length + 1}` },
      members,
      reuse,
    });
    if (acceptedEvents.length >= MAX_VISIBLE_EVENTS) break;
  }

  const research = opts.research ?? researchEventDescription;
  const extract = opts.extract ?? (opts.propose ? async () => [] : extractEventContext);
  const learnedAt = new Date().toISOString();
  let linksCreated = 0;
  let eventsCreated = 0;
  let eventsReused = 0;
  let membersLinked = 0;
  let nodesCreated = 0;
  let nodesReused = 0;
  const eventSamples: VisibleEdgeAnalysisResult["events"] = [];
  const created: CreatedNodeResult[] = [];
  const structuralLinks: LinkProposal[] = [];
  const refs = new Map<
    string,
    { id: string; logicalId: string; name: string; kind: string }
  >();
  for (const node of nodes) {
    refs.set(node.catalogId, {
      id: node.id,
      logicalId: node.logicalId,
      name: node.name,
      kind: node.kind,
    });
  }

  for (let i = 0; i < acceptedEvents.length; i++) {
    const event = acceptedEvents[i]!;
    await progress(
      opts.onProgress,
      `Researching “${event.proposal.name}”…`,
      60 + Math.round((i / Math.max(1, acceptedEvents.length)) * 20),
      i + 1,
      acceptedEvents.length,
    );
    const excerpts = event.members
      .map((m) => `${m.name}: ${m.excerpt}`)
      .join("\n")
      .slice(0, 4000);
    let description = clip(event.proposal.summary || event.proposal.reason || event.proposal.name, 600);
    let researched = false;
    const researchStarted = Date.now();
    try {
      const written = await withHeartbeat(
        research({
          name: event.proposal.name,
          searchQuery: event.proposal.searchQuery,
          summary: event.proposal.summary || event.proposal.reason,
          excerpts,
        }),
        async () => {
          const seconds = Math.max(1, Math.round((Date.now() - researchStarted) / 1000));
          await progress(
            opts.onProgress,
            `Still researching “${event.proposal.name}”… ${seconds}s`,
            60 + Math.round((i / Math.max(1, acceptedEvents.length)) * 20),
            i + 1,
            acceptedEvents.length,
          );
        },
      );
      if (written.trim()) {
        description = written.trim();
        researched = description !== (event.proposal.summary || "").trim();
      }
    } catch {
      researched = false;
    }

    let hub = event.reuse;
    let reused = Boolean(hub);
    if (!hub) {
      const startDate = /^\d{4}-\d{2}-\d{2}/.test(event.proposal.startDate ?? "")
        ? event.proposal.startDate!.slice(0, 10)
        : undefined;
      hub = await opts.provider.createRecord(
        "Episode",
        {
          name: event.proposal.name,
          text: description,
          schemaType: SCHEMA_ORG.Event,
          schema: schemaOrgEvent(event.proposal.name, {
            description,
            ...(startDate ? { startDate } : {}),
          }),
          alfred: {
            entityClass: event.proposal.kind === "episode" ? "episode" : "event",
            visibility: "private" as const,
            confidence: researched ? 0.8 : 0.65,
          },
          learnedAt,
          ...(startDate ? { validTimeStart: startDate, validFrom: startDate } : {}),
          provenance: {
            sourceType: "visible_edge_analysis",
            extractionMethod: researched ? "web_search" : "visible_context",
            learnedAt,
          },
        },
        undefined,
        { reindex: false },
      );
      eventsCreated += 1;
    } else {
      eventsReused += 1;
      if (researched && description.length > (hub.text?.length ?? 0)) {
        hub = await opts.provider.updateRecord(
          hub.id,
          { text: description },
          { reindex: false },
        );
      }
    }

    const reason = clip(
      event.proposal.reason || `part of ${event.proposal.name}`,
      160,
    );
    let attached = 0;
    for (const member of event.members) {
      if (asDid(member.id) === asDid(hub.id)) continue;
      if (await attachAbout(opts.provider, member.id, hub.id, reason, learnedAt)) attached += 1;
    }
    membersLinked += attached;
    const eventKind = event.proposal.kind === "episode" ? "episode" : "event";
    created.push({ kind: eventKind, name: event.proposal.name, reused });
    if (event.proposal.ref) {
      refs.set(event.proposal.ref, {
        id: hub.id,
        logicalId: logicalOf(hub.id),
        name: hub.name ?? event.proposal.name,
        kind: eventKind,
      });
    }
    eventSamples.push({
      name: event.proposal.name,
      members: event.members.map((m) => m.name),
      reused,
      researched,
    });

    const extras = await extract({
      eventName: event.proposal.name,
      description,
      excerpts,
      existingNames: [...takenNames, ...seenNodeNames, normName(event.proposal.name)],
    });
    for (const extra of extras) {
      if (acceptedNodes.length >= MAX_CREATED_NODES) break;
      const added = considerNode(extra);
      if (!added || !event.proposal.ref) continue;
      structuralLinks.push({
        from: event.proposal.ref,
        to: added.ref,
        predicate: added.kind === "place" ? "locatedAt" : added.kind === "person" ? "relatedTo" : "relatedTo",
        reason:
          added.kind === "place"
            ? `venue for ${event.proposal.name}`
            : added.kind === "organization"
              ? `host of ${event.proposal.name}`
              : `part of ${event.proposal.name}`,
      });
    }
  }

  await progress(
    opts.onProgress,
    acceptedNodes.length
      ? `Writing ${acceptedNodes.length} related record${acceptedNodes.length === 1 ? "" : "s"}…`
      : "Writing links…",
    78,
    0,
    acceptedNodes.length,
  );
  for (const proposal of acceptedNodes) {
    const text = clip(proposal.summary || proposal.name, 2000);
    const made = await createDescribedNode(opts.provider, proposal, text, learnedAt);
    refs.set(proposal.ref, {
      id: made.rev.id,
      logicalId: logicalOf(made.rev.id),
      name: made.rev.name ?? proposal.name,
      kind: proposal.kind,
    });
    created.push({ kind: proposal.kind, name: proposal.name, reused: made.reused });
    if (made.reused) nodesReused += 1;
    else nodesCreated += 1;
    const eventRef = acceptedEvents.length === 1 ? acceptedEvents[0]!.proposal.ref : undefined;
    if (
      eventRef &&
      (proposal.kind === "place" || proposal.kind === "organization" || proposal.kind === "person") &&
      !structuralLinks.some((link) => link.to === proposal.ref && link.from === eventRef)
    ) {
      structuralLinks.push({
        from: eventRef,
        to: proposal.ref,
        predicate: proposal.kind === "place" ? "locatedAt" : "relatedTo",
        reason:
          proposal.kind === "place"
            ? `venue for ${acceptedEvents[0]!.proposal.name}`
            : proposal.kind === "organization"
              ? `host of ${acceptedEvents[0]!.proposal.name}`
              : `part of ${acceptedEvents[0]!.proposal.name}`,
      });
    }
  }

  const catalog = [...refs.entries()].map(([catalogId, rec]) => ({
    catalogId,
    id: rec.id,
    logicalId: rec.logicalId,
    name: rec.name,
    kind: rec.kind,
    summary: "",
    isCollection: false,
  }));
  const filtered = filterLinkProposals({
    catalog,
    proposals: [...structuralLinks, ...foldedLinks],
    edges: opts.provider.sqlite.listAllEdges(40_000),
  });
  const linkBudget = filtered.accepted.slice(0, MAX_VISIBLE_LINKS);
  for (const link of linkBudget) {
    await writeInferredLink(
      opts.provider,
      link.fromId,
      link.toId,
      link.predicate,
      link.reason,
      learnedAt,
    );
    linksCreated += 1;
  }

  await progress(opts.onProgress, "Rebuilding graph index…", 92);
  await opts.provider.rebuildIndexes();

  const done = [
    eventsCreated ? `${eventsCreated} event${eventsCreated === 1 ? "" : "s"}` : "",
    nodesCreated ? `${nodesCreated} record${nodesCreated === 1 ? "" : "s"}` : "",
    linksCreated ? `${linksCreated} link${linksCreated === 1 ? "" : "s"}` : "",
  ]
    .filter(Boolean)
    .join(", ");
  await progress(
    opts.onProgress,
    done ? `Created ${done}` : "No new records or connections in this view",
    100,
    linksCreated + eventsCreated + nodesCreated,
    linkBudget.length + acceptedEvents.length + acceptedNodes.length,
  );

  return {
    visible: nodes.length,
    linksCreated,
    linksSkipped: filtered.skippedAlreadyLinked + filtered.skippedInvalid,
    eventsCreated,
    eventsReused,
    membersLinked,
    nodesCreated,
    nodesReused,
    samples: linkBudget.slice(0, 8).map((link) => ({
      from: link.fromName,
      predicate: link.predicate,
      to: link.toName,
      reason: link.reason,
    })),
    events: eventSamples,
    created,
  };
}

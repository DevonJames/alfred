/**
 * Published memory-graph collections.
 * Registry of handles comes later; this host is @devon unless ALFRED_PUBLIC_HANDLE is set.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { revisionPlainText } from "@alfred/memory";
import { desktopDataFile } from "./data-root.js";
import { loadMemoryGraph, loadMemoryRecordDetail, type GraphLink, type GraphNode } from "./memory-graph.js";

export interface PublicCollectionNode {
  id: string;
  label: string;
  type: string;
  schemaType: string | null;
  degree: number;
  text: string;
}

export interface PublicCollectionLink {
  source: string;
  target: string;
  predicate: string;
}

export interface PublicAudioNotePhoto {
  id: string;
  filename: string;
  url: string;
}

export interface PublicAudioNote {
  id: string;
  title: string;
  summary: string;
  expandedSummary: string | null;
  takeaways: string[];
  expandedTakeaways: string[];
  nextSteps: Array<{ text: string; assignee?: string; dueDate?: string }>;
  openQuestions: string[];
  attendees: string[];
  location: string | null;
  transcript: string;
  durationSeconds: number | null;
  createdAt: string;
  photos: PublicAudioNotePhoto[];
}

export interface PublicCollection {
  slug: string;
  name: string;
  description: string;
  handle: string;
  publishedAt: string;
  nodeCount: number;
  linkCount: number;
  nodes: PublicCollectionNode[];
  links: PublicCollectionLink[];
}

export interface PublicCollectionSummary {
  slug: string;
  name: string;
  description: string;
  handle: string;
  publishedAt: string;
  nodeCount: number;
  linkCount: number;
  publicUrl: string;
  localUrl: string;
}

interface StoreFile {
  handle: string;
  collections: PublicCollection[];
}

export function publicHandle(): string {
  const raw = process.env.ALFRED_PUBLIC_HANDLE?.trim() || "devon";
  return raw.replace(/^@+/, "").toLowerCase().replace(/[^a-z0-9._-]+/g, "") || "devon";
}

export function publicSiteOrigin(): string {
  return (process.env.ALFRED_PUBLIC_SITE_URL?.trim() || "https://public.alfrd.net").replace(/\/$/, "");
}

export function publicCollectionPath(handle: string, slug: string): string {
  return `/@${handle}/${slug}`;
}

export function publicCollectionUrl(handle: string, slug: string): string {
  return `${publicSiteOrigin()}${publicCollectionPath(handle, slug)}`;
}

export function localCollectionUrl(handle: string, slug: string): string {
  const port = process.env.PORT?.trim() || "3000";
  return `http://127.0.0.1:${port}/public${publicCollectionPath(handle, slug)}`;
}

export function publicNoteBasePath(handle: string, slug: string, noteId: string): string {
  return `/public/@${handle}/${slug}/notes/${encodeURIComponent(noteId)}`;
}

export function collectionHasNote(col: PublicCollection, noteId: string): boolean {
  const want = String(noteId || "").trim();
  return col.nodes.some((node) => node.id === want && String(node.type || "").trim() === "Episode");
}

export function slugFromName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.slice(0, 80) || "collection";
}

export function uniqueSlug(base: string, existing: Iterable<string>): string {
  const taken = new Set(existing);
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i += 1) {
    const next = `${base}-${i}`;
    if (!taken.has(next)) return next;
  }
  return `${base}-${Date.now()}`;
}

export function unionNodeIds(...groups: Array<Iterable<string | null | undefined>>): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const group of groups) {
    for (const raw of group) {
      const id = String(raw || "").trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

export function normalizeHandleParam(raw: string): string {
  return String(raw || "")
    .trim()
    .replace(/^@+/, "")
    .toLowerCase();
}

export function selectCollectionGraph<N extends { id: string }, L extends { source: string; target: string }>(
  nodes: N[],
  links: L[],
  selectedIds: Iterable<string>,
): { nodes: N[]; links: L[] } {
  const keep = new Set([...selectedIds].map((id) => String(id || "").trim()).filter(Boolean));
  const selected = nodes.filter((n) => keep.has(n.id));
  const ids = new Set(selected.map((n) => n.id));
  const among = links.filter((l) => ids.has(l.source) && ids.has(l.target));
  return { nodes: selected, links: among };
}

export function noteSummaryFromText(text: string): string {
  const parts = String(text || "")
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts[0] || "";
}

export function fallbackNotesFromNodes(nodes: PublicCollectionNode[]): PublicAudioNote[] {
  return nodes
    .filter((node) => String(node.type || "").trim() === "Episode")
    .map((node) => ({
      id: node.id,
      title: node.label || "Audio note",
      summary: noteSummaryFromText(node.text),
      expandedSummary: null,
      takeaways: [],
      expandedTakeaways: [],
      nextSteps: [],
      openQuestions: [],
      attendees: [],
      location: null,
      transcript: "",
      durationSeconds: null,
      createdAt: "",
      photos: [],
    }));
}

function sortPublicNotes(notes: PublicAudioNote[]): PublicAudioNote[] {
  return notes.slice().sort((a, b) => {
    if (a.createdAt && b.createdAt) return a.createdAt.localeCompare(b.createdAt);
    return 0;
  });
}

export async function resolvePublicCollectionNotes(
  nodes: PublicCollectionNode[],
  opts?: { handle?: string; slug?: string },
): Promise<PublicAudioNote[]> {
  const { getAudioNote } = await import("./notes/service.js");
  const handle = opts?.handle || publicHandle();
  const slug = opts?.slug || "";
  const resolved: PublicAudioNote[] = [];
  for (const node of nodes) {
    if (String(node.type || "").trim() !== "Episode") continue;
    try {
      const note = await getAudioNote(node.id);
      if (!note) continue;
      const base = slug ? publicNoteBasePath(handle, slug, note.id) : "";
      resolved.push({
        id: note.id,
        title: note.title,
        summary: note.summary,
        expandedSummary: note.expandedSummary,
        takeaways: note.takeaways,
        expandedTakeaways: note.expandedTakeaways,
        nextSteps: note.nextSteps,
        openQuestions: note.openQuestions,
        attendees: note.attendees.map((item) => item.name),
        location: note.location,
        transcript: note.transcript,
        durationSeconds: note.durationSeconds,
        createdAt: note.createdAt,
        photos: note.photos.map((photo) => ({
          id: photo.id,
          filename: photo.filename,
          url: base ? `${base}/photos/${encodeURIComponent(photo.id)}` : photo.url,
        })),
      });
    } catch {
      // Keep going — a missing note should not hide the rest.
    }
  }
  if (resolved.length) return sortPublicNotes(resolved);
  return fallbackNotesFromNodes(nodes);
}

function storePath(): string {
  const override = process.env.ALFRED_PUBLIC_COLLECTIONS_PATH;
  if (override) return resolve(override);
  return desktopDataFile("public-collections.json");
}

async function loadStore(): Promise<StoreFile> {
  const handle = publicHandle();
  try {
    const raw = await readFile(storePath(), "utf8");
    const parsed = JSON.parse(raw) as Partial<StoreFile>;
    return {
      handle: typeof parsed.handle === "string" && parsed.handle.trim() ? parsed.handle : handle,
      collections: Array.isArray(parsed.collections) ? parsed.collections : [],
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { handle, collections: [] };
    throw err;
  }
}

async function saveStore(file: StoreFile): Promise<void> {
  const path = storePath();
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(file, null, 2)}\n`, "utf8");
}

function summarize(col: PublicCollection): PublicCollectionSummary {
  return {
    slug: col.slug,
    name: col.name,
    description: col.description,
    handle: col.handle,
    publishedAt: col.publishedAt,
    nodeCount: col.nodeCount,
    linkCount: col.linkCount,
    publicUrl: publicCollectionUrl(col.handle, col.slug),
    localUrl: localCollectionUrl(col.handle, col.slug),
  };
}

export async function listPublicCollections(handle?: string): Promise<PublicCollectionSummary[]> {
  const store = await loadStore();
  const want = handle ? normalizeHandleParam(handle) : store.handle;
  if (want !== store.handle) return [];
  return store.collections
    .slice()
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
    .map(summarize);
}

export async function getPublicCollection(
  handle: string,
  slug: string,
): Promise<PublicCollection | null> {
  const store = await loadStore();
  if (normalizeHandleParam(handle) !== store.handle) return null;
  const want = String(slug || "").trim().toLowerCase();
  return store.collections.find((c) => c.slug === want) ?? null;
}

export interface PublicCollectionEditor {
  slug: string;
  name: string;
  description: string;
  handle: string;
  publishedAt: string;
  nodeCount: number;
  linkCount: number;
  nodeIds: string[];
  publicUrl: string;
  localUrl: string;
}

export function toCollectionEditor(col: PublicCollection): PublicCollectionEditor {
  return {
    ...summarize(col),
    nodeIds: col.nodes.map((node) => node.id),
  };
}

export async function getHostPublicCollection(slug: string): Promise<PublicCollection | null> {
  return getPublicCollection(publicHandle(), slug);
}

async function publicTextFor(id: string, fallback: string): Promise<string> {
  try {
    const detail = await loadMemoryRecordDetail(id);
    if (!detail?.revision) return fallback;
    return revisionPlainText(detail.revision) || fallback;
  } catch {
    return fallback;
  }
}

function nodeFallbackText(node: GraphNode): string {
  return [node.label, node.searchText].filter(Boolean).join("\n\n").trim();
}

async function snapshotCollectionGraph(nodeIds: string[]): Promise<{
  nodes: PublicCollectionNode[];
  links: PublicCollectionLink[];
}> {
  const ids = unionNodeIds(nodeIds);
  if (!ids.length) throw new Error("Select at least one memory");

  const graph = await loadMemoryGraph({
    hideArtifacts: false,
    hideConversationTurns: false,
    hideProvenanceEdges: true,
  });
  const { nodes, links } = selectCollectionGraph(graph.nodes, graph.links, ids);
  if (!nodes.length) throw new Error("None of the selected memories are in the graph");

  const publicNodes: PublicCollectionNode[] = [];
  for (const node of nodes) {
    const text = await publicTextFor(node.id, nodeFallbackText(node));
    publicNodes.push({
      id: node.id,
      label: node.label,
      type: node.type,
      schemaType: node.schemaType,
      degree: node.degree,
      text,
    });
  }

  return {
    nodes: publicNodes,
    links: links.map((l: GraphLink) => ({
      source: l.source,
      target: l.target,
      predicate: l.predicate,
    })),
  };
}

function applySnapshot(
  col: PublicCollection,
  snap: { nodes: PublicCollectionNode[]; links: PublicCollectionLink[] },
): PublicCollection {
  return {
    ...col,
    nodes: snap.nodes,
    links: snap.links,
    nodeCount: snap.nodes.length,
    linkCount: snap.links.length,
  };
}

function requireCollection(store: StoreFile, slug: string): { index: number; collection: PublicCollection } {
  const want = String(slug || "").trim().toLowerCase();
  const index = store.collections.findIndex((c) => c.slug === want);
  if (index < 0) throw new Error("Collection not found");
  return { index, collection: store.collections[index]! };
}

export async function createPublicCollection(input: {
  name: string;
  description?: string;
  nodeIds: string[];
}): Promise<PublicCollectionSummary> {
  const name = String(input.name || "").trim();
  if (!name) throw new Error("Name is required");
  const snap = await snapshotCollectionGraph(input.nodeIds);

  const store = await loadStore();
  const handle = publicHandle();
  store.handle = handle;
  const slug = uniqueSlug(
    slugFromName(name),
    store.collections.map((c) => c.slug),
  );
  const collection: PublicCollection = applySnapshot(
    {
      slug,
      name,
      description: String(input.description || "").trim(),
      handle,
      publishedAt: new Date().toISOString(),
      nodeCount: 0,
      linkCount: 0,
      nodes: [],
      links: [],
    },
    snap,
  );
  store.collections.push(collection);
  await saveStore(store);
  return summarize(collection);
}

export async function addNodesToPublicCollection(input: {
  slug: string;
  nodeIds: string[];
}): Promise<PublicCollectionSummary> {
  const added = unionNodeIds(input.nodeIds);
  if (!added.length) throw new Error("Select at least one memory");
  const store = await loadStore();
  const { index, collection } = requireCollection(store, input.slug);
  const existingById = new Map(collection.nodes.map((node) => [node.id, node]));
  const ids = unionNodeIds(existingById.keys(), added);
  const graph = await loadMemoryGraph({
    hideArtifacts: false,
    hideConversationTurns: false,
    hideProvenanceEdges: true,
  });
  const { nodes, links } = selectCollectionGraph(graph.nodes, graph.links, ids);
  if (!nodes.length) throw new Error("None of the selected memories are in the graph");

  const publicNodes: PublicCollectionNode[] = [];
  for (const node of nodes) {
    const keep = existingById.get(node.id);
    if (keep) {
      publicNodes.push(keep);
      continue;
    }
    const text = await publicTextFor(node.id, nodeFallbackText(node));
    publicNodes.push({
      id: node.id,
      label: node.label,
      type: node.type,
      schemaType: node.schemaType,
      degree: node.degree,
      text,
    });
  }

  const next = applySnapshot(collection, {
    nodes: publicNodes,
    links: links.map((l: GraphLink) => ({
      source: l.source,
      target: l.target,
      predicate: l.predicate,
    })),
  });
  store.handle = publicHandle();
  store.collections[index] = next;
  await saveStore(store);
  return summarize(next);
}

export async function updatePublicCollection(input: {
  slug: string;
  name?: string;
  description?: string;
  nodeIds?: string[];
}): Promise<PublicCollectionSummary> {
  const store = await loadStore();
  const { index, collection } = requireCollection(store, input.slug);
  const name = input.name !== undefined ? String(input.name || "").trim() : collection.name;
  if (!name) throw new Error("Name is required");
  const description =
    input.description !== undefined ? String(input.description || "").trim() : collection.description;
  const nodeIds = input.nodeIds !== undefined ? unionNodeIds(input.nodeIds) : collection.nodes.map((node) => node.id);
  const snap = await snapshotCollectionGraph(nodeIds);
  const next = applySnapshot(
    {
      ...collection,
      name,
      description,
    },
    snap,
  );
  store.handle = publicHandle();
  store.collections[index] = next;
  await saveStore(store);
  return summarize(next);
}

export async function deletePublicCollection(slug: string): Promise<PublicCollectionSummary> {
  const store = await loadStore();
  const { index, collection } = requireCollection(store, slug);
  store.collections.splice(index, 1);
  await saveStore(store);
  return summarize(collection);
}

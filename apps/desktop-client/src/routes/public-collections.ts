/**
 * Public collection pages (public.alfrd.net/@handle/slug).
 * Paths are parsed by hand — Hono treats `/@:handle` as a param name, so it never matches.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import {
  collectionHasNote,
  getPublicCollection,
  listPublicCollections,
  normalizeHandleParam,
  publicHandle,
  resolvePublicCollectionNotes,
} from "../lib/public-collections.js";
import { briefNoteMe, readNoteBriefAudio, readNotePhotoBytes } from "../lib/notes/service.js";

export const publicCollectionsRouter = new Hono();

const uiDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../ui");
const vendorDir = path.join(uiDir, "vendor");
const VENDOR_FILES = new Set([
  "three.min.js",
  "3d-force-graph.min.js",
  "CopyShader.js",
  "LuminosityHighPassShader.js",
  "EffectComposer.js",
  "ShaderPass.js",
  "RenderPass.js",
  "UnrealBloomPass.js",
]);

function handleOf(raw: string | undefined): string {
  return normalizeHandleParam(raw ?? "");
}

function notThisHost(handle: string): boolean {
  return handle !== publicHandle();
}

function parsePublicPath(pathname: string): { handle: string; slug: string; rest: string } | null {
  const trimmed = pathname.replace(/^\/public\/?/, "/");
  const parts = trimmed.split("/").filter(Boolean);
  if (!parts.length) return null;
  const handle = handleOf(parts[0]);
  if (!handle) return null;
  const slug = String(parts[1] || "").trim().toLowerCase();
  const rest = parts.slice(2).join("/");
  return { handle, slug, rest };
}

function parseNoteRest(rest: string): { noteId: string; tail: string } | null {
  const parts = rest.split("/").filter(Boolean);
  if (parts[0] !== "notes" || !parts[1]) return null;
  return { noteId: decodeURIComponent(parts[1]), tail: parts.slice(2).join("/") };
}

publicCollectionsRouter.all("*", async (c) => {
  const parsed = parsePublicPath(new URL(c.req.url).pathname);
  if (!parsed) return c.text("Not found", 404);
  const { handle, slug, rest } = parsed;
  if (notThisHost(handle)) return c.text(`This host is @${publicHandle()}`, 404);
  const noteRest = slug ? parseNoteRest(rest) : null;

  if (noteRest && noteRest.tail === "brief-me" && (c.req.method === "GET" || c.req.method === "POST")) {
    const col = await getPublicCollection(handle, slug);
    if (!col || !collectionHasNote(col, noteRest.noteId)) {
      return c.json({ error: "not_found", message: "Note is not in this collection" }, 404);
    }
    try {
      const brief = await briefNoteMe(noteRest.noteId);
      return c.json({
        brief: {
          speech: brief.speech,
          hash: brief.hash,
          mimeType: brief.mimeType || "audio/mpeg",
          byteLength: brief.byteLength,
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = message.includes("not found") ? 404 : message.includes("ELEVENLABS") ? 503 : 500;
      return c.json({ error: message }, status);
    }
  }

  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    return c.text("Method not allowed", 405);
  }

  if (slug && noteRest && noteRest.tail.startsWith("photos/")) {
    const col = await getPublicCollection(handle, slug);
    if (!col || !collectionHasNote(col, noteRest.noteId)) return c.text("Not found", 404);
    const photoId = decodeURIComponent(noteRest.tail.slice("photos/".length).split("/")[0] || "");
    const file = await readNotePhotoBytes(noteRest.noteId, photoId);
    if (!file) return c.text("Not found", 404);
    const safeName = file.filename.replace(/[\r\n"]/g, "");
    return c.body(Uint8Array.from(file.bytes), 200, {
      "Content-Type": file.mimeType,
      "Content-Disposition": `inline; filename="${safeName}"`,
      "Cache-Control": "public, max-age=3600",
    });
  }

  if (slug && noteRest && noteRest.tail === "brief-me/audio") {
    const col = await getPublicCollection(handle, slug);
    if (!col || !collectionHasNote(col, noteRest.noteId)) return c.text("Not found", 404);
    const hash = (new URL(c.req.url).searchParams.get("hash") ?? "").trim();
    if (!hash) return c.json({ error: "hash is required" }, 400);
    const file = await readNoteBriefAudio(noteRest.noteId, hash);
    if (!file) return c.json({ error: "Briefing audio not found" }, 404);
    return c.body(Uint8Array.from(file.bytes), 200, {
      "Content-Type": file.mimeType,
      "Content-Disposition": `inline; filename="${file.filename}"`,
      "Cache-Control": "public, max-age=3600",
    });
  }

  if (slug && rest === "app.js") {
    const js = await readFile(path.join(uiDir, "public-collection.js"), "utf8");
    return c.body(js, 200, {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "no-store",
    });
  }

  if (slug && rest === "graph-beta.js") {
    const js = await readFile(path.join(uiDir, "memory-graph-beta.js"), "utf8");
    return c.body(js, 200, {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "no-store",
    });
  }

  if (slug && rest.startsWith("vendor/")) {
    const file = rest.slice("vendor/".length);
    if (!VENDOR_FILES.has(file)) return c.text("Not found", 404);
    const js = await readFile(path.join(vendorDir, file), "utf8");
    return c.body(js, 200, {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=86400",
    });
  }

  if (slug && rest === "data") {
    const col = await getPublicCollection(handle, slug);
    if (!col) return c.json({ error: "not_found", message: `No collection ${slug}` }, 404);
    const notes = await resolvePublicCollectionNotes(col.nodes, { handle, slug });
    return c.json({ ...col, notes });
  }

  if (slug && !rest) {
    const col = await getPublicCollection(handle, slug);
    if (!col) return c.text("Collection not found", 404);
    const html = await readFile(path.join(uiDir, "public-collection.html"), "utf8");
    const stamped = html
      .replaceAll("__TITLE__", escapeHtml(col.name))
      .replaceAll("__HANDLE__", escapeHtml(col.handle))
      .replaceAll("__SLUG__", escapeHtml(col.slug));
    return c.html(stamped);
  }

  if (!slug) {
    const items = await listPublicCollections(handle);
    const html = await readFile(path.join(uiDir, "public-collections.html"), "utf8");
    const list = items.length
      ? items
          .map(
            (item) =>
              `<li><a href="/public/@${escapeHtml(item.handle)}/${escapeHtml(item.slug)}"><strong>${escapeHtml(item.name)}</strong></a><p class="url">${escapeHtml(item.publicUrl)}</p><p>${escapeHtml(item.description || `${item.nodeCount} memories`)}</p></li>`,
          )
          .join("")
      : "<li class='empty-list'>No public collections yet.</li>";
    return c.html(html.replaceAll("__HANDLE__", escapeHtml(handle)).replace("__LIST__", list));
  }

  return c.text("Not found", 404);
});

function escapeHtml(value: string): string {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

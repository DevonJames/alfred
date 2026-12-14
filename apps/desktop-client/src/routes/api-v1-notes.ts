import { Hono } from "hono";
import { audioForm } from "../lib/notes/handlers.js";
import {
  createNoteFromAudio,
  deleteAudioNote,
  getAudioNote,
  listAudioNotes,
  queueNoteFromAudio,
  retryNoteDetails,
  retryNoteTranscript,
} from "../lib/notes/service.js";
import { toV1Note, v1NotesEnvelope } from "../lib/notes/v1-compat.js";
import { requireSidecarOrDevice } from "../middleware/sidecar-or-device.js";

/**
 * Compatibility surface for app.alfrd.net, which reads `{ data: Note[] }`
 * from GET /api/v1/notes. iOS keeps using /api/notes `{ notes }`.
 */
export const apiV1NotesRouter = new Hono();

function isPublicV1Read(path: string): boolean {
  const rel = path.replace(/^\/api\/v1\/notes/, "") || "/";
  const route = rel.startsWith("/") ? rel : `/${rel}`;
  const parts = route.replace(/\/+$/, "").slice(1).split("/").filter(Boolean);
  return parts.length <= 1;
}

function fail(message: string, status: 400 | 404 | 500) {
  return { error: { message } } as const;
}

apiV1NotesRouter.use("*", async (c, next) => {
  if (c.req.method === "GET" && isPublicV1Read(c.req.path)) return next();
  return requireSidecarOrDevice(c, next);
});

apiV1NotesRouter.get("/", async (c) => {
  try {
    const notes = await listAudioNotes();
    return c.json(v1NotesEnvelope(notes, c.req.query("limit")));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[notes] v1 list failed:", message);
    return c.json(fail(message, 500), 500);
  }
});

apiV1NotesRouter.post("/from-audio", async (c) => {
  try {
    const input = await audioForm(c);
    const note = await createNoteFromAudio(input);
    return c.json({ data: toV1Note(note) });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = message.includes("required") ? 400 : 500;
    return c.json(fail(message, status), status);
  }
});

apiV1NotesRouter.post("/from-audio-async", async (c) => {
  try {
    const input = await audioForm(c);
    const { job, note } = await queueNoteFromAudio(input);
    return c.json({ data: toV1Note({ ...note, jobId: job.id, job }) });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = message.includes("required") ? 400 : 500;
    return c.json(fail(message, status), status);
  }
});

apiV1NotesRouter.post("/:id/retry-details", async (c) => {
  try {
    const id = c.req.param("id") ?? "";
    const note = await retryNoteDetails(id);
    return c.json({ data: toV1Note(note) });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = message.includes("not found") ? 404 : 500;
    return c.json(fail(message, status), status);
  }
});

apiV1NotesRouter.post("/:id/retry-transcript", async (c) => {
  try {
    const id = c.req.param("id") ?? "";
    const job = await retryNoteTranscript(id);
    const note = await getAudioNote(id);
    if (!note) return c.json(fail("Note not found", 404), 404);
    return c.json({ data: toV1Note({ ...note, jobId: job.id, job }) });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = message.includes("not found") ? 404 : 500;
    return c.json(fail(message, status), status);
  }
});

apiV1NotesRouter.delete("/:id", async (c) => {
  try {
    const id = c.req.param("id") ?? "";
    const ok = await deleteAudioNote(id);
    if (!ok) return c.json(fail("Note not found", 404), 404);
    return new Response(null, { status: 204 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json(fail(message, 500), 500);
  }
});

apiV1NotesRouter.get("/:id", async (c) => {
  const id = c.req.param("id") ?? "";
  if (!id) return c.json(fail("Note not found", 404), 404);
  const note = await getAudioNote(id);
  if (!note) return c.json(fail("Note not found", 404), 404);
  return c.json({ data: toV1Note(note) });
});

import { Hono } from "hono";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  handleAsideSignoff,
  handleAttachAsides,
  handleAttachPhoto,
  handleAudio,
  handleCompleteUpload,
  handleCreateUpload,
  handleFromAudio,
  handleFromAudioAsync,
  handleGetJob,
  handleGetNote,
  handleNoteReport,
  handleGetUpload,
  handleListNotes,
  handlePhoto,
  handlePutUploadChunk,
  handleVideo,
  handleBriefAudio,
  handleBriefMe,
  handleExpandDetails,
  handleRetryDetails,
  handleRetryTranscript,
  handleUpdateDetails,
} from "../lib/notes/handlers.js";

const uiDir = resolve(dirname(fileURLToPath(import.meta.url)), "../ui");

export const notesUiRouter = new Hono();

notesUiRouter.get("/", async (c) => {
  const html = await readFile(resolve(uiDir, "notes.html"), "utf8");
  return c.html(html);
});

notesUiRouter.get("/vendor/livekit-client.umd.js", async (c) => {
  const umd = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../voice-client/node_modules/livekit-client/dist/livekit-client.umd.js",
  );
  try {
    const js = await readFile(umd);
    return c.body(new Uint8Array(js), 200, {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "public, max-age=86400",
    });
  } catch (err) {
    console.error("[notes] livekit client bundle missing:", err);
    return c.body("", 404, { "content-type": "text/javascript; charset=utf-8" });
  }
});

notesUiRouter.get("/list", handleListNotes);
notesUiRouter.post("/aside-signoff", handleAsideSignoff);
notesUiRouter.post("/uploads", handleCreateUpload);
notesUiRouter.get("/uploads/:uploadId", handleGetUpload);
notesUiRouter.put("/uploads/:uploadId/chunks/:index", handlePutUploadChunk);
notesUiRouter.post("/uploads/:uploadId/complete", handleCompleteUpload);
notesUiRouter.post("/from-audio", handleFromAudio);
notesUiRouter.post("/from-audio-async", handleFromAudioAsync);
notesUiRouter.post("/:id/asides", handleAttachAsides);
notesUiRouter.get("/jobs/:jobId", handleGetJob);
notesUiRouter.get("/:id/report", handleNoteReport);
notesUiRouter.get("/:id/audio", handleAudio);
notesUiRouter.get("/:id/photos/:photoId", handlePhoto);
notesUiRouter.post("/:id/photos", handleAttachPhoto);
notesUiRouter.get("/:id/videos/:videoId", handleVideo);
notesUiRouter.post("/:id/retry-details", handleRetryDetails);
notesUiRouter.post("/:id/expand-details", handleExpandDetails);
notesUiRouter.post("/:id/retry-transcript", handleRetryTranscript);
notesUiRouter.patch("/:id", handleUpdateDetails);
notesUiRouter.post("/:id/brief-me", handleBriefMe);
notesUiRouter.get("/:id/brief-me/audio", handleBriefAudio);
notesUiRouter.get("/:id", handleGetNote);

import { Hono } from "hono";
import {
  handleAsideSignoff,
  handleAttachAsides,
  handleAttachPhoto,
  handleAttachVideo,
  handleAudio,
  handleAudioChunk,
  handleAudioMeta,
  handleCompleteUpload,
  handleCompleteVideoUpload,
  handleCreateUpload,
  handleCreateVideoUpload,
  handleFromAudio,
  handleFromAudioAsync,
  handleGetJob,
  handleGetNote,
  handleNoteReport,
  handleGetUpload,
  handleGetVideoUpload,
  handleListNotes,
  handlePhoto,
  handlePhotoChunk,
  handlePhotoMeta,
  handlePutUploadChunk,
  handlePutVideoUploadChunk,
  handleBriefAudio,
  handleBriefAudioChunk,
  handleBriefAudioMeta,
  handleBriefMe,
  handleExpandDetails,
  handleRetryDetails,
  handleRetryTranscript,
  handleUpdateDetails,
  handleVideo,
  handleVideoChunk,
  handleVideoMeta,
} from "../lib/notes/handlers.js";
import { requireSidecarOrDevice } from "../middleware/sidecar-or-device.js";

export const apiNotesRouter = new Hono();

/** List/detail/report match the public /notes UI so a claimed browser can read them. */
function isPublicNotesRead(path: string): boolean {
  const rel = path.replace(/^\/api\/notes/, "") || "/";
  const route = rel.startsWith("/") ? rel : `/${rel}`;
  const parts = route.replace(/\/+$/, "").slice(1).split("/").filter(Boolean);
  if (parts.length === 0) return true;
  if (parts.length === 1 && parts[0] !== "jobs" && parts[0] !== "uploads") return true;
  if (parts.length === 2 && parts[1] === "report") return true;
  return false;
}

apiNotesRouter.use("*", async (c, next) => {
  if (c.req.method === "GET" && isPublicNotesRead(c.req.path)) return next();
  return requireSidecarOrDevice(c, next);
});

apiNotesRouter.get("/", handleListNotes);
apiNotesRouter.post("/from-audio", handleFromAudio);
apiNotesRouter.post("/from-audio-async", handleFromAudioAsync);
apiNotesRouter.post("/aside-signoff", handleAsideSignoff);
apiNotesRouter.post("/uploads", handleCreateUpload);
apiNotesRouter.get("/uploads/:uploadId", handleGetUpload);
apiNotesRouter.put("/uploads/:uploadId/chunks/:index", handlePutUploadChunk);
apiNotesRouter.post("/uploads/:uploadId/complete", handleCompleteUpload);
apiNotesRouter.get("/jobs/:jobId", handleGetJob);
apiNotesRouter.get("/:id/report", handleNoteReport);
apiNotesRouter.get("/:id/audio/meta", handleAudioMeta);
apiNotesRouter.get("/:id/audio/chunks/:index", handleAudioChunk);
apiNotesRouter.get("/:id/audio", handleAudio);
apiNotesRouter.get("/:id/photos/:photoId/meta", handlePhotoMeta);
apiNotesRouter.get("/:id/photos/:photoId/chunks/:index", handlePhotoChunk);
apiNotesRouter.get("/:id/photos/:photoId", handlePhoto);
apiNotesRouter.post("/:id/photos", handleAttachPhoto);
apiNotesRouter.post("/:id/videos", handleCreateVideoUpload);
apiNotesRouter.post("/:id/videos/direct", handleAttachVideo);
apiNotesRouter.get("/:id/videos/uploads/:uploadId", handleGetVideoUpload);
apiNotesRouter.put("/:id/videos/uploads/:uploadId/chunks/:index", handlePutVideoUploadChunk);
apiNotesRouter.post("/:id/videos/uploads/:uploadId/complete", handleCompleteVideoUpload);
apiNotesRouter.get("/:id/videos/:videoId/meta", handleVideoMeta);
apiNotesRouter.get("/:id/videos/:videoId/chunks/:index", handleVideoChunk);
apiNotesRouter.get("/:id/videos/:videoId", handleVideo);
apiNotesRouter.post("/:id/retry-details", handleRetryDetails);
apiNotesRouter.post("/:id/expand-details", handleExpandDetails);
apiNotesRouter.post("/:id/retry-transcript", handleRetryTranscript);
apiNotesRouter.patch("/:id", handleUpdateDetails);
apiNotesRouter.post("/:id/brief-me", handleBriefMe);
apiNotesRouter.get("/:id/brief-me/audio/meta", handleBriefAudioMeta);
apiNotesRouter.get("/:id/brief-me/audio/chunks/:index", handleBriefAudioChunk);
apiNotesRouter.get("/:id/brief-me/audio", handleBriefAudio);
apiNotesRouter.post("/:id/asides", handleAttachAsides);
apiNotesRouter.get("/:id", handleGetNote);

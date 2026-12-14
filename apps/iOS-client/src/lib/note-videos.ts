import * as FileSystem from "expo-file-system/legacy";
import * as MediaLibrary from "expo-media-library";
import * as VideoThumbnails from "expo-video-thumbnails";
import { prepareNoteStill } from "./note-stills";
import type { NoteStillInput, NoteVideoInput } from "./note-upload";

function videoMime(filename: string): string {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (ext === "mov") return "video/quicktime";
  if (ext === "webm") return "video/webm";
  if (ext === "m4v") return "video/mp4";
  return "video/mp4";
}

async function copyToCache(uri: string, filename: string): Promise<string> {
  const dir = `${FileSystem.cacheDirectory}note-videos`;
  const info = await FileSystem.getInfoAsync(dir);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  }
  const dest = `${dir}/${filename}`;
  await FileSystem.copyAsync({ from: uri, to: dest });
  return dest;
}

export async function saveVideoToLibrary(uri: string): Promise<void> {
  const permission = await MediaLibrary.requestPermissionsAsync(true);
  if (!permission.granted) {
    throw new Error("Photo library permission is required to save the video.");
  }
  await MediaLibrary.saveToLibraryAsync(uri);
}

export async function prepareNoteVideo(opts: {
  uri: string;
  offsetSeconds: number;
  durationSeconds: number;
  audioFileOffsetSeconds: number;
  capturedAt?: string;
}): Promise<{ video: NoteVideoInput; still: NoteStillInput | null }> {
  const ext = opts.uri.toLowerCase().split(".").pop()?.replace(/[^a-z0-9]/g, "") || "mov";
  const filename = `note-video-${Date.now()}.${ext === "mp4" || ext === "mov" || ext === "m4v" ? ext : "mov"}`;
  const uri = await copyToCache(opts.uri, filename);
  const capturedAt = opts.capturedAt ?? new Date().toISOString();
  const video: NoteVideoInput = {
    uri,
    filename,
    mimeType: videoMime(filename),
    offsetSeconds: Math.max(0, Math.round(opts.offsetSeconds)),
    durationSeconds: Math.max(0, Math.round(opts.durationSeconds)),
    audioFileOffsetSeconds: Math.max(0, opts.audioFileOffsetSeconds),
    capturedAt,
  };

  let still: NoteStillInput | null = null;
  try {
    const thumb = await VideoThumbnails.getThumbnailAsync(opts.uri, { time: 0 });
    if (thumb.uri) {
      still = await prepareNoteStill({
        uri: thumb.uri,
        offsetSeconds: video.offsetSeconds,
        capturedAt,
      });
    }
  } catch {
    still = null;
  }

  return { video, still };
}

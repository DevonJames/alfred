/**
 * Download a stored note video with the device token, then play a local file.
 */
import { File, Paths } from "expo-file-system";
import { isRelayUrl, useConnection } from "./connection";
import { assetHeaders, assetUrl, getNoteVideoChunk, getNoteVideoMeta } from "./desktop-api";

function decodeBase64(data: string): Uint8Array {
  const binary = globalThis.atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function cacheFile(noteId: string, videoId: string, filename: string): File {
  const ext = filename.toLowerCase().split(".").pop()?.replace(/[^a-z0-9]/g, "") || "mp4";
  const safe = videoId.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-48);
  return new File(Paths.cache, `note-video-${noteId.slice(-12)}-${safe}.${ext}`);
}

async function writeCache(file: File, bytes: Uint8Array): Promise<string> {
  if (file.exists) file.delete();
  file.create();
  file.write(bytes);
  return file.uri;
}

async function downloadWholeFile(
  noteId: string,
  videoId: string,
  filename: string,
  byteLength: number,
): Promise<string> {
  const uri = assetUrl(
    `/api/notes/${encodeURIComponent(noteId)}/videos/${encodeURIComponent(videoId)}`,
  );
  if (!uri) throw new Error("Not connected to your Mac.");
  const response = await fetch(uri, { headers: assetHeaders() });
  if (!response.ok) {
    throw new Error(`Couldn't download that video (${response.status}).`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (byteLength > 0 && bytes.byteLength !== byteLength) {
    throw new Error("The video download was incomplete.");
  }
  return writeCache(cacheFile(noteId, videoId, filename), bytes);
}

async function downloadRelayedChunks(
  noteId: string,
  videoId: string,
  filename: string,
  totalChunks: number,
  byteLength: number,
): Promise<string> {
  const file = cacheFile(noteId, videoId, filename);
  if (file.exists) file.delete();
  file.create();
  const handle = file.open();
  try {
    for (let index = 0; index < totalChunks; index += 1) {
      const chunk = await getNoteVideoChunk(noteId, videoId, index);
      handle.writeBytes(decodeBase64(chunk.data));
    }
  } catch (err) {
    handle.close();
    if (file.exists) file.delete();
    throw err;
  }
  handle.close();
  if (byteLength > 0 && file.size !== byteLength) {
    file.delete();
    throw new Error("The video download was incomplete.");
  }
  return file.uri;
}

export async function playableNoteVideo(noteId: string, videoId: string): Promise<{ uri: string }> {
  const serverUrl = useConnection.getState().serverUrl;
  if (!serverUrl) throw new Error("Not connected to your Mac.");

  const meta = await getNoteVideoMeta(noteId, videoId);
  const file = cacheFile(noteId, videoId, meta.filename);
  if (file.exists && file.size === meta.byteLength) {
    return { uri: file.uri };
  }

  if (isRelayUrl(serverUrl)) {
    return {
      uri: await downloadRelayedChunks(noteId, videoId, meta.filename, meta.totalChunks, meta.byteLength),
    };
  }
  return { uri: await downloadWholeFile(noteId, videoId, meta.filename, meta.byteLength) };
}

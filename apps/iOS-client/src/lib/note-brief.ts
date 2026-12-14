import { File, Paths } from "expo-file-system";
import { isRelayUrl, useConnection } from "./connection";
import { assetHeaders, assetUrl, getNoteBriefAudioChunk, getNoteBriefAudioMeta } from "./desktop-api";

function decodeBase64(data: string): Uint8Array {
  const binary = globalThis.atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function cacheFile(noteId: string, hash: string): File {
  return new File(Paths.cache, `note-brief-${noteId}-${hash}.mp3`);
}

async function writeCache(file: File, bytes: Uint8Array): Promise<string> {
  if (file.exists) file.delete();
  file.create();
  file.write(bytes);
  return file.uri;
}

export async function playableNoteBrief(noteId: string, hash: string): Promise<{ uri: string }> {
  const serverUrl = useConnection.getState().serverUrl;
  if (!serverUrl) throw new Error("Not connected to your Mac.");
  const meta = await getNoteBriefAudioMeta(noteId, hash);
  const file = cacheFile(noteId, hash);
  if (file.exists && file.size === meta.byteLength) {
    return { uri: file.uri };
  }

  if (isRelayUrl(serverUrl)) {
    if (file.exists) file.delete();
    file.create();
    const handle = file.open();
    try {
      for (let index = 0; index < meta.totalChunks; index += 1) {
        const chunk = await getNoteBriefAudioChunk(noteId, hash, index);
        handle.writeBytes(decodeBase64(chunk.data));
      }
    } catch (err) {
      handle.close();
      if (file.exists) file.delete();
      throw err;
    }
    handle.close();
    return { uri: file.uri };
  }

  const uri = assetUrl(
    `/api/notes/${encodeURIComponent(noteId)}/brief-me/audio?hash=${encodeURIComponent(hash)}`,
  );
  if (!uri) throw new Error("Not connected to your Mac.");
  const response = await fetch(uri, { headers: assetHeaders() });
  if (!response.ok) throw new Error(`Couldn't download that briefing (${response.status}).`);
  return { uri: await writeCache(file, new Uint8Array(await response.arrayBuffer())) };
}

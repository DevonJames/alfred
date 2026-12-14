import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import * as ImagePicker from "expo-image-picker";
import {
  audioMimeFromFilename,
  IMPORTED_PHOTO_OFFSET_SECONDS,
} from "./note-import-format";
import { prepareNoteStill } from "./note-stills";
import type { NoteStillInput } from "./note-upload";

export {
  audioMimeFromFilename,
  IMPORTED_PHOTO_OFFSET_SECONDS,
  LONG_IMPORT_BYTES,
  shouldUseLongImport,
  titleFromFilename,
} from "./note-import-format";

const AUDIO_TYPES = [
  "audio/*",
  "public.audio",
  "public.mp3",
  "public.mpeg-4-audio",
  "com.apple.m4a-audio",
  "com.microsoft.waveform-audio",
  "public.aac-audio",
];

export interface ImportedAudio {
  uri: string;
  filename: string;
  mimeType: string;
  byteLength: number;
}

async function copyToImportCache(uri: string, filename: string): Promise<string> {
  const dir = `${FileSystem.cacheDirectory}note-imports`;
  const info = await FileSystem.getInfoAsync(dir);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  }
  const safe = filename.replace(/[^\w.\-]+/g, "_") || `recording-${Date.now()}.m4a`;
  const dest = `${dir}/${Date.now()}-${safe}`;
  await FileSystem.copyAsync({ from: uri, to: dest });
  return dest;
}

async function fileSize(uri: string): Promise<number> {
  const info = await FileSystem.getInfoAsync(uri);
  if (!info.exists || info.isDirectory || typeof info.size !== "number") {
    throw new Error("That audio file is missing on this phone.");
  }
  return info.size;
}

export async function pickNoteAudioFile(): Promise<ImportedAudio | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: AUDIO_TYPES,
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (result.canceled || !result.assets[0]) return null;
  const asset = result.assets[0];
  const filename = asset.name?.trim() || `recording-${Date.now()}.m4a`;
  const mimeType = audioMimeFromFilename(filename, asset.mimeType ?? undefined);
  const uri = await copyToImportCache(asset.uri, filename);
  return {
    uri,
    filename,
    mimeType,
    byteLength: asset.size && asset.size > 0 ? asset.size : await fileSize(uri),
  };
}

export async function pickNoteImportPhotos(already = 0): Promise<NoteStillInput[]> {
  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) {
    throw new Error("Photo library permission is required to attach pictures.");
  }
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images"],
    quality: 0.85,
    allowsMultipleSelection: true,
    selectionLimit: Math.max(1, 12 - already),
  });
  if (result.canceled) return [];
  const stills: NoteStillInput[] = [];
  for (const asset of result.assets) {
    stills.push(
      await prepareNoteStill({
        uri: asset.uri,
        offsetSeconds: IMPORTED_PHOTO_OFFSET_SECONDS,
        capturedAt: new Date().toISOString(),
      }),
    );
  }
  return stills;
}

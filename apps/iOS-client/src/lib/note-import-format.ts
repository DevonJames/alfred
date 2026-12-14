/** Library photos have no recording timecode, so they attach at the start. */
export const IMPORTED_PHOTO_OFFSET_SECONDS = 0;

/** Cloud STT rejects a single file over ~25 MB; long mode chunks it. */
export const LONG_IMPORT_BYTES = 25 * 1024 * 1024;

export function audioMimeFromFilename(filename: string, fallback?: string): string {
  if (fallback?.startsWith("audio/")) return fallback;
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  switch (ext) {
    case "wav":
      return "audio/wav";
    case "mp3":
      return "audio/mpeg";
    case "aac":
      return "audio/aac";
    case "caf":
      return "audio/x-caf";
    case "aif":
    case "aiff":
      return "audio/aiff";
    case "m4a":
    case "mp4":
    default:
      return "audio/mp4";
  }
}

export function shouldUseLongImport(byteLength: number): boolean {
  return byteLength > LONG_IMPORT_BYTES;
}

export function titleFromFilename(filename: string): string {
  return filename.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
}

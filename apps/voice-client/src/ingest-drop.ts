/** Same file types as Memory → Ingest. Mode is chosen from the extension. */
export type TalkIngestMode = "knowledge" | "document" | "photo" | "node-bundle";

const PHOTO = new Set(["jpg", "jpeg", "png", "gif", "webp", "bmp", "tif", "tiff", "heic", "heif"]);

export function ingestModeForFilename(filename: string): TalkIngestMode | null {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (ext === "pdf" || ext === "docx") return "document";
  if (PHOTO.has(ext)) return "photo";
  if (ext === "zip") return "node-bundle";
  if (ext === "txt" || ext === "text" || ext === "md" || ext === "markdown" || ext === "mdown" || ext === "rtf" || ext === "json") {
    return "knowledge";
  }
  return null;
}

export function filesFromDataTransfer(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files = Array.from(data.files ?? []);
  return files.filter((file) => file.size > 0 || file.name);
}

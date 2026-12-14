import type { AudioNoteDto } from "./service.js";

/** Shape expected by app.alfrd.net (`{ data: Note }` / `{ data: Note[] }`). */
export type V1Note = AudioNoteDto & { sourceType: "voice" };

export function toV1Note(note: AudioNoteDto): V1Note {
  return { ...note, sourceType: "voice" };
}

export function v1NotesEnvelope(notes: AudioNoteDto[], limitRaw?: string): { data: V1Note[] } {
  const limit = Number(limitRaw);
  const sliced = Number.isFinite(limit) && limit > 0 ? notes.slice(0, limit) : notes;
  return { data: sliced.map(toV1Note) };
}

/**
 * Persist NVC practice feedback as a dated document + searchable memory note.
 */
import {
  buildNvcFeedbackMarkdown,
  nvcFeedbackFilename,
  nvcRememberNote,
  NVC_ENTITY_NAME,
  NVC_MEMORY_LABEL,
  type NvcRubricDisplay,
} from "@alfred/core";
import { ingestDocument } from "@alfred/memory";
import type { AlfredBrain } from "./brain.js";

export async function saveNvcPracticeFeedback(
  brain: AlfredBrain,
  rubric: NvcRubricDisplay,
): Promise<{ filename: string; markdown: string }> {
  const markdown = rubric.markdown.trim() || buildNvcFeedbackMarkdown(rubric);
  const filename = nvcFeedbackFilename({
    date: new Date(rubric.when),
    mode: rubric.mode,
    topic: rubric.topic,
  });
  const bytes = Buffer.from(markdown, "utf8");

  await ingestDocument({
    filename,
    bytes,
    text: markdown,
    profileId: brain.profileId,
    label: NVC_MEMORY_LABEL,
  });

  await brain.structuredMemory.remember({
    entities: [
      {
        name: NVC_ENTITY_NAME,
        entityClass: "Thing",
        summary: "Nonviolent Communication practice session records and feedback over time",
      },
    ],
    notes: [nvcRememberNote({ ...rubric, markdown }, filename)],
  });

  return { filename, markdown };
}

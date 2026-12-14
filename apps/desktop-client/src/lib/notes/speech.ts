import { sanitizeForSpeech } from "@alfred/briefing";

export interface NoteSpeechSource {
  title?: string | null;
  summary?: string | null;
  takeaways?: string[];
  nextSteps?: Array<{ text?: string; assignee?: string; dueDate?: string }>;
  openQuestions?: string[];
  attendees?: Array<string | { name?: string }>;
  location?: string | null;
}

const TAKEAWAY_LEADS = ["First", "Next", "Then", "Also", "Finally"];

export function joinSpoken(items: string[]): string {
  const clean = items.map((item) => item.trim()).filter(Boolean);
  if (clean.length === 0) return "";
  if (clean.length === 1) return clean[0]!;
  if (clean.length === 2) return `${clean[0]} and ${clean[1]}`;
  return `${clean.slice(0, -1).join(", ")}, and ${clean[clean.length - 1]}`;
}

export function asSpokenSentence(text: string): string {
  const trimmed = text.trim().replace(/[.!?]+$/g, "");
  return trimmed ? `${trimmed}.` : "";
}

export function speakIsoDate(value: string): string {
  const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return value.trim();
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (Number.isNaN(date.getTime())) return value.trim();
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

function attendeeNames(attendees: NoteSpeechSource["attendees"]): string[] {
  return (attendees ?? [])
    .map((item) => (typeof item === "string" ? item : item.name ?? ""))
    .map((name) => name.trim())
    .filter(Boolean);
}

function lowerFirst(text: string): string {
  return text.replace(/^[A-Z]/, (ch) => ch.toLowerCase());
}

function speakAction(step: { text?: string; assignee?: string; dueDate?: string }): string {
  const text = step.text?.trim();
  if (!text) return "";
  const core = step.assignee?.trim()
    ? asSpokenSentence(`${step.assignee.trim()} should ${lowerFirst(text)}`)
    : asSpokenSentence(text);
  if (!step.dueDate?.trim()) return core;
  return `${core.replace(/\.$/, "")}. Due ${speakIsoDate(step.dueDate)}.`;
}

function speakTakeaways(items: string[]): string {
  const sentences = items.map((item) => asSpokenSentence(item)).filter(Boolean);
  if (!sentences.length) return "";
  if (sentences.length === 1) return `The takeaway is ${sentences[0]!.replace(/^\w/, (ch) => ch.toLowerCase())}`;
  const spoken = sentences.map((sentence, index) => {
    const lead =
      index === 0
        ? TAKEAWAY_LEADS[0]
        : index === sentences.length - 1
          ? TAKEAWAY_LEADS[TAKEAWAY_LEADS.length - 1]
          : TAKEAWAY_LEADS[Math.min(index, TAKEAWAY_LEADS.length - 2)];
    return `${lead}, ${sentence.replace(/^\w/, (ch) => ch.toLowerCase())}`;
  });
  return `The takeaways. ${spoken.join(" ")}`;
}

/** Turn a finished note's on-screen analysis into spoken prose for TTS. */
export function formatNoteForSpeech(note: NoteSpeechSource): string {
  const parts: string[] = [];
  const title = note.title?.trim();
  parts.push(title ? `Here's your note, ${title}.` : "Here's your note.");

  if (note.location?.trim()) {
    parts.push(asSpokenSentence(`This was at ${note.location.trim()}`));
  }

  const people = attendeeNames(note.attendees);
  if (people.length) {
    parts.push(asSpokenSentence(`People in this note: ${joinSpoken(people)}`));
  }

  if (note.summary?.trim()) {
    parts.push(asSpokenSentence(note.summary));
  }

  const takeaways = speakTakeaways(note.takeaways ?? []);
  if (takeaways) parts.push(takeaways);

  const actions = (note.nextSteps ?? []).map(speakAction).filter(Boolean);
  if (actions.length) {
    parts.push(`Action items. ${actions.join(" ")}`);
  }

  const questions = (note.openQuestions ?? []).map((item) => asSpokenSentence(item)).filter(Boolean);
  if (questions.length) {
    parts.push(`Open questions. ${questions.join(" ")}`);
  }

  return sanitizeForSpeech(parts.filter(Boolean).join(" "));
}
